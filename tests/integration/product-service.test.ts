// Integration suite for the catalogue write module (src/server/products/service.ts):
// `saveProduct` and `setProductStatus`.
//
// The module's refusals and its writes are decided by predicates and constraints inside
// PostgreSQL — ownership as a `where` clause, `Product.slug`, `ProductImage.publicId` and
// `ProductVariant(productId, optionKey)` as the unique backstops, the composite foreign keys on
// `ProductShippingRate` that tie a link to its own shop, the `stock >= 0` CHECK, and the guarded
// `updateMany` whose prior-status predicate turns a concurrent advance into a no-op — so every
// assertion runs against the real database from TEST_DATABASE_URL rather than a mock.
//
// Cloudinary is the one boundary replaced: `cloudinary.uploader.destroy` is stubbed so no request
// can leave the host, while `destroyShopImage`'s own folder check and the service's best-effort
// cleanup both run for real. `truncateAll()` empties the tables before every case, so each one
// starts from an empty catalogue and no case reads data another case or a sibling suite created.

import { randomUUID } from 'node:crypto';

import type { Prisma, Product, ProductStatus } from '@prisma/client';
import { v2 as cloudinary } from 'cloudinary';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Hooks on the two top-level delegates `setProductStatus` calls. The guarded `updateMany` reports
// a zero count only when another request moved the row between the read and the write, and the
// re-read after that reports a missing row only when the product was deleted in the same window;
// both are application outcomes of a database race, so the case supplies the count the race would
// have produced and lets every other statement reach PostgreSQL.
const productHooks = vi.hoisted(() => ({
  findFirst: null as null | ((args: Prisma.ProductFindFirstArgs) => Promise<unknown>),
  updateMany: null as null | ((args: Prisma.ProductUpdateManyArgs) => Promise<{ count: number }>),
}));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');

  // Called as a member expression on the real delegate so Prisma's dispatch keeps its own
  // receiver; every method the service and the shops queries it reaches use is delegated here,
  // and an unexpected one fails loudly with its name instead of returning undefined.
  const call = (target: object, method: string, args: unknown): Promise<unknown> => {
    const fn = (target as Record<string, unknown>)[method];
    if (typeof fn !== 'function') {
      throw new Error(
        `tests/integration/product-service.test.ts: the Prisma delegate has no ${method}()`,
      );
    }
    return (fn as (a: unknown) => Promise<unknown>).call(target, args);
  };

  return {
    prisma: {
      $transaction: (arg: unknown) =>
        (testDb.$transaction as unknown as (a: unknown) => Promise<unknown>).call(testDb, arg),
      // `saveProduct` reads the seeded Category and reaches the shops domain for its rates;
      // `listShippingRates` reads ShippingRate and `getShopCapabilities` reads Shop.
      category: { findUnique: (args: unknown) => call(testDb.category, 'findUnique', args) },
      shippingRate: { findMany: (args: unknown) => call(testDb.shippingRate, 'findMany', args) },
      shop: { findUnique: (args: unknown) => call(testDb.shop, 'findUnique', args) },
      product: {
        findFirst: (args: unknown) =>
          productHooks.findFirst === null
            ? call(testDb.product, 'findFirst', args)
            : productHooks.findFirst(args as Prisma.ProductFindFirstArgs),
        updateMany: (args: unknown) =>
          productHooks.updateMany === null
            ? (call(testDb.product, 'updateMany', args) as Promise<{ count: number }>)
            : productHooks.updateMany(args as Prisma.ProductUpdateManyArgs),
      },
    },
  };
});

import { MAX_PRODUCT_IMAGES, MAX_UPLOAD_BYTES } from '@/lib/constants';
import { OwnershipError } from '@/lib/errors';
import type { ProductFormInput, ProductImageInput } from '@/lib/validations/product';
import {
  saveProduct,
  setProductStatus,
  type MissingPrerequisite,
  type SaveProductOutcome,
  type SavedProduct,
  type SetProductStatusOutcome,
} from '@/server/products/service';

import { testDb, truncateAll } from '../support/db';
import {
  createCartItem,
  createCategory,
  createProduct,
  createProductImage,
  createProductShippingRate,
  createProductVariant,
  createShippingRate,
  createShop,
} from '../support/factories';

// The sentences the module renders verbatim in a form field error or a publish Alert.
const NOT_FOUND_MESSAGE = 'Product not found for this shop.';
const FOREIGN_IMAGE_MESSAGE = 'That upload does not belong to your shop. Upload the photo again.';
const DUPLICATE_IMAGE_MESSAGE = 'The same photo is listed twice. Remove the duplicate and save again.';
const REJECTED_IMAGE_MESSAGE = 'That photo could not be accepted and was removed. Upload it again.';
const OVERSIZE_IMAGE_MESSAGE = `A photo is larger than ${
  MAX_UPLOAD_BYTES / (1024 * 1024)
} MB and was removed. Upload a smaller image.`;
const MAX_IMAGES_MESSAGE = `A product can show at most ${MAX_PRODUCT_IMAGES} photos.`;
const FOREIGN_RATE_MESSAGE = "That shipping rate is not one of your shop's active rates.";
const UNKNOWN_CATEGORY_MESSAGE = 'Choose a category.';
const DUPLICATE_PHOTO_ROW_MESSAGE =
  'One of those photos is already used by another product. Upload it again.';
const SLUG_CONFLICT_MESSAGE = 'Could not build a unique product URL from that title.';

/** The publish prerequisites, in the order the service reports them. */
const PUBLISH_PREREQUISITES: readonly MissingPrerequisite[] = [
  { code: 'IMAGE', message: 'Add at least one photo before publishing.' },
  { code: 'VARIANT', message: 'Add at least one variant before publishing.' },
  { code: 'SHIPPING_RATE', message: 'Attach at least one active shipping rate before publishing.' },
  {
    code: 'STRIPE_CHARGES_DISABLED',
    message: 'Connect Stripe and enable charges before publishing products.',
  },
];

const destroySpy = vi.spyOn(cloudinary.uploader, 'destroy');

/** A token unique to this process and call, usable inside any unique column or slug. */
const uniqueToken = (): string => randomUUID().replace(/-/g, '').slice(0, 16);

/** Returns the item at `index`, failing with a clear message when it is absent. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`expected an entry at index ${index} of ${items.length}`);
  }
  return item;
}

/** An uploaded photo in the shape `productImageSchema` produces, inside `shopId`'s own folder. */
function uploadedImage(
  shopId: string,
  name: string,
  overrides: Partial<ProductImageInput> = {},
): ProductImageInput {
  const publicId = `shops/${shopId}/${name}-${uniqueToken()}`;
  return {
    publicId,
    url: `https://res.cloudinary.com/placeholder-cloud/image/upload/f_auto,q_auto,c_fill,w_800/${publicId}.jpg`,
    width: 1200,
    height: 900,
    bytes: 250_000,
    format: 'jpg',
    ...overrides,
  };
}

/**
 * Validated `saveProduct` input: one size option, a single variant and no photos or rates, so a
 * case adds only what it is about. Each call creates its own Category, unless the case supplies
 * one.
 */
async function newInput(overrides: Partial<ProductFormInput> = {}): Promise<ProductFormInput> {
  const category = await createCategory();
  return {
    title: `Stoneware Mug ${uniqueToken()}`,
    description: 'A hand-thrown stoneware mug finished in a speckled ash glaze.',
    categoryId: category.id,
    priceCents: 4800,
    optionNames: ['size'],
    variants: [{ options: { size: 'Medium' }, priceCents: 4800, stock: 7 }],
    images: [],
    shippingRateIds: [],
    ...overrides,
  };
}

/** Unwraps the accepted outcome of `saveProduct`, failing the case with the field errors it made. */
function savedOf(outcome: SaveProductOutcome): SavedProduct {
  if (!outcome.ok) {
    throw new Error(`expected the save to succeed, got ${JSON.stringify(outcome.fieldErrors)}`);
  }
  return outcome.product;
}

/** Unwraps the accepted outcome of `setProductStatus`, failing the case with the refusal it made. */
function advancedOf(outcome: SetProductStatusOutcome): Extract<SetProductStatusOutcome, { ok: true }> {
  if (!outcome.ok) {
    throw new Error(`expected the status change to succeed, got ${outcome.reason}`);
  }
  return outcome;
}

/** The slugs of every product written with this title, so a refusal can show it wrote nothing. */
async function slugsTitled(title: string): Promise<string[]> {
  const rows = await testDb.product.findMany({ where: { title }, select: { slug: true } });
  return rows.map((row) => row.slug);
}

/**
 * Waits until a statement in this test database is blocked on a lock, or fails once the window
 * passes. Only this suite holds a lock in its own clone database, so the first waiting backend is
 * the statement the case deliberately blocked.
 */
async function waitForBlockedStatement(): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await testDb.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting
      FROM pg_stat_activity
      WHERE datname = current_database() AND state = 'active' AND wait_event_type = 'Lock'
    `;
    if ((rows[0]?.waiting ?? 0) > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('no statement in the test database blocked on a lock within the wait window');
}

/** A product in `shopId` holding every publish prerequisite, ready for `setProductStatus`. */
async function publishableProduct(
  shopId: string,
  overrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
): Promise<Product> {
  const product = await createProduct({
    shopId,
    status: 'DRAFT',
    publishedAt: null,
    optionNames: ['size'],
    ...overrides,
  });
  await createProductImage({ productId: product.id, position: 0 });
  await createProductVariant({ productId: product.id, options: { size: 'Medium' } });
  const rate = await createShippingRate({ shopId });
  await createProductShippingRate({ productId: product.id, shippingRateId: rate.id });
  return product;
}

beforeEach(async () => {
  await truncateAll();
  destroySpy.mockReset();
  // A resolved destroy is the ordinary path; the cleanup-failure case overrides it.
  destroySpy.mockResolvedValue({ result: 'ok' });
});

afterEach(() => {
  productHooks.findFirst = null;
  productHooks.updateMany = null;
});

afterAll(async () => {
  await testDb.$disconnect();
});

describe('saveProduct', () => {
  describe('creating a product', () => {
    it('writes a DRAFT product with its photos, variants and shipping-rate links', async () => {
      const shop = await createShop();
      const token = uniqueToken();
      const title = `Ash Glaze Mug ${token}`;
      const standard = await createShippingRate({ shopId: shop.id });
      const priority = await createShippingRate({
        shopId: shop.id,
        name: 'Priority Courier',
        speed: 'PRIORITY',
        priceCents: 2200,
      });
      const hero = uploadedImage(shop.id, 'hero', { altText: '  A mug on the wheel  ' });
      const detail = uploadedImage(shop.id, 'detail', { altText: '   ' });
      const input = await newInput({
        title,
        images: [hero, detail],
        shippingRateIds: [standard.id, priority.id, standard.id],
        variants: [
          { options: { size: 'Medium' }, priceCents: 4800, stock: 7, sku: '  MUG-M  ' },
          { options: { size: 'Large' }, priceCents: 5200, stock: 2, sku: '   ' },
        ],
      });

      const saved = savedOf(await saveProduct(input, shop.id));

      expect(saved).toMatchObject({ status: 'DRAFT', slug: `ash-glaze-mug-${token}` });
      const row = await testDb.product.findUniqueOrThrow({ where: { id: saved.id } });
      expect(row).toMatchObject({
        shopId: shop.id,
        categoryId: input.categoryId,
        slug: saved.slug,
        title,
        description: input.description,
        priceCents: 4800,
        currency: 'USD',
        status: 'DRAFT',
        optionNames: ['size'],
        publishedAt: null,
      });

      const images = await testDb.productImage.findMany({
        where: { productId: saved.id },
        orderBy: { position: 'asc' },
      });
      expect(images).toHaveLength(2);
      expect(at(images, 0)).toMatchObject({
        publicId: hero.publicId,
        url: hero.url,
        width: 1200,
        height: 900,
        position: 0,
        altText: 'A mug on the wheel',
      });
      // A photo submitted without a position takes its index in the array, and a blank alt
      // text is stored as null.
      expect(at(images, 1)).toMatchObject({
        publicId: detail.publicId,
        position: 1,
        altText: null,
      });

      const variants = await testDb.productVariant.findMany({
        where: { productId: saved.id },
        orderBy: { optionKey: 'asc' },
      });
      expect(variants.map((variant) => variant.optionKey)).toEqual(['size=large', 'size=medium']);
      expect(at(variants, 0)).toMatchObject({
        label: 'Large',
        options: { size: 'Large' },
        priceCents: 5200,
        stock: 2,
        sku: null,
      });
      expect(at(variants, 1)).toMatchObject({
        label: 'Medium',
        options: { size: 'Medium' },
        priceCents: 4800,
        stock: 7,
        sku: 'MUG-M',
      });

      // The repeated shipping rate id collapses to one link, and every link carries the
      // product's own shopId, which the composite foreign keys reconcile with both parents.
      const links = await testDb.productShippingRate.findMany({ where: { productId: saved.id } });
      expect(links).toHaveLength(2);
      expect(links.map((link) => link.shippingRateId).sort()).toEqual(
        [standard.id, priority.id].sort(),
      );
      expect(links.every((link) => link.shopId === shop.id && link.productId === saved.id)).toBe(
        true,
      );
      expect(destroySpy).not.toHaveBeenCalled();
    });

    it('accepts a seeded placeholder photo beside a Cloudinary delivery URL', async () => {
      const shop = await createShop();
      const input = await newInput({
        images: [
          {
            publicId: `shops/${shop.id}/seed-${uniqueToken()}`,
            url: '/seed/product-01.svg',
            width: 1000,
            height: 1000,
            position: 0,
          },
        ],
      });

      const saved = savedOf(await saveProduct(input, shop.id));

      const images = await testDb.productImage.findMany({ where: { productId: saved.id } });
      expect(images).toHaveLength(1);
      expect(at(images, 0)).toMatchObject({
        url: '/seed/product-01.svg',
        width: 1000,
        height: 1000,
        altText: null,
      });
      expect(destroySpy).not.toHaveBeenCalled();
    });
  });

  describe('slug derivation', () => {
    it('appends -2 … -6 to a taken slug and then a random suffix', async () => {
      const shop = await createShop();
      const token = uniqueToken();
      const input = await newInput({ title: `Slug Collision ${token}` });
      const base = `slug-collision-${token}`;

      const saved: SavedProduct[] = [];
      for (let attempt = 0; attempt < 7; attempt += 1) {
        saved.push(savedOf(await saveProduct(input, shop.id)));
      }

      expect(saved.slice(0, 6).map((product) => product.slug)).toEqual([
        base,
        `${base}-2`,
        `${base}-3`,
        `${base}-4`,
        `${base}-5`,
        `${base}-6`,
      ]);
      expect(at(saved, 6).slug).toMatch(new RegExp(`^${base}-[0-9a-f]{8}$`));
      expect((await slugsTitled(input.title)).sort()).toEqual(
        saved.map((product) => product.slug).sort(),
      );
    });

    it('caps a long title at 60 characters and trims the dash the cap leaves', async () => {
      const shop = await createShop();
      // 59 characters, so the 60th character of the slugified title is the dash before `tail`.
      const source = `${uniqueToken()}${uniqueToken()}${uniqueToken()}${uniqueToken()}`;
      const lead = `z${source.slice(0, 58)}`;
      expect(lead).toHaveLength(59);
      const input = await newInput({ title: `${lead} tail words` });

      const saved = savedOf(await saveProduct(input, shop.id));

      expect(saved.slug).toBe(lead);
      expect(saved.slug.length).toBe(59);
    });

    it('falls back to `product` when the title has no alphanumeric characters', async () => {
      const shop = await createShop();

      const saved = savedOf(await saveProduct(await newInput({ title: '!!! ???' }), shop.id));

      // The catalogue is empty, so the bare fallback slug is free.
      expect(saved.slug).toBe('product');
    });

    it('maps the unique slug index backstop to a title field error', async () => {
      const shop = await createShop();
      const category = await createCategory();
      const token = uniqueToken();
      const title = `Slug Backstop ${token}`;
      const base = `slug-backstop-${token}`;
      const input = await newInput({ title });

      // Hold an uncommitted product on the slug this save will choose: the save's `findMany`
      // cannot see an uncommitted row, so it picks the base slug, and the unique index blocks
      // its insert until the holder commits — at which point the insert fails on the collision.
      let releaseHolder = (): void => {};
      const held = new Promise<void>((resolve) => {
        releaseHolder = resolve;
      });
      let holderInserted = (): void => {};
      const ready = new Promise<void>((resolve) => {
        holderInserted = resolve;
      });
      const holder = testDb.$transaction(
        async (tx) => {
          await tx.product.create({
            data: {
              shopId: shop.id,
              categoryId: category.id,
              slug: base,
              title: 'Held Slug Holder',
              description: 'Holds the slug until the concurrent create has collided with it.',
              priceCents: 1000,
            },
          });
          holderInserted();
          await held;
        },
        { timeout: 20_000 },
      );
      await ready;

      const pending = saveProduct(input, shop.id).then(
        (outcome) => outcome,
        (error: unknown) => error,
      );
      try {
        await waitForBlockedStatement();
      } finally {
        releaseHolder();
        await holder;
      }
      const outcome = await pending;

      expect(outcome).toEqual({
        ok: false,
        fieldErrors: { title: [SLUG_CONFLICT_MESSAGE] },
      });
      expect(await slugsTitled(input.title)).toEqual([]);
    });
  });

  describe('refusals before any write', () => {
    it.each<{
      name: string;
      optionNames: string[];
      variants: ProductFormInput['variants'];
      message: string;
    }>([
      {
        name: 'a variant matrix with no variants',
        optionNames: ['size'],
        variants: [],
        message: 'A product needs at least one variant.',
      },
      {
        name: 'two variants sharing one option combination',
        optionNames: ['size'],
        variants: [
          { options: { size: 'Medium' }, priceCents: 4800, stock: 2 },
          { options: { size: 'medium' }, priceCents: 4800, stock: 3 },
        ],
        message: 'Two variants share the options size=medium.',
      },
      {
        name: 'a variant whose options do not match the declared names',
        optionNames: ['size'],
        variants: [{ options: { color: 'blue' }, priceCents: 4800, stock: 2 }],
        message: "Variant 1 has options color but this product's options are size.",
      },
    ])('refuses $name with a variants field error', async ({ optionNames, variants, message }) => {
      const shop = await createShop();
      const input = await newInput({ optionNames, variants });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { variants: [message] } });
      expect(await slugsTitled(input.title)).toEqual([]);
    });

    it('refuses more than the photo ceiling without destroying any asset', async () => {
      const shop = await createShop();
      const images = Array.from({ length: MAX_PRODUCT_IMAGES + 1 }, (_, index) =>
        uploadedImage(shop.id, `extra-${index}`),
      );
      const input = await newInput({ images });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { images: [MAX_IMAGES_MESSAGE] } });
      expect(await slugsTitled(input.title)).toEqual([]);
      expect(destroySpy).not.toHaveBeenCalled();
    });

    it("refuses a photo uploaded into another shop's folder without touching it", async () => {
      const shop = await createShop();
      const other = await createShop();
      const foreign = uploadedImage(other.id, 'foreign');
      const input = await newInput({ images: [foreign] });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { images: [FOREIGN_IMAGE_MESSAGE] } });
      expect(await slugsTitled(input.title)).toEqual([]);
      expect(destroySpy).not.toHaveBeenCalled();
    });

    it('refuses the same publicId listed twice in one submission', async () => {
      const shop = await createShop();
      const image = uploadedImage(shop.id, 'twice');
      const input = await newInput({ images: [image, { ...image, position: 1 }] });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { images: [DUPLICATE_IMAGE_MESSAGE] } });
      expect(await slugsTitled(input.title)).toEqual([]);
      expect(destroySpy).not.toHaveBeenCalled();
    });

    it('removes every unusable photo and reports the first rejection', async () => {
      const shop = await createShop();
      const lookAlike = uploadedImage(shop.id, 'look-alike', {
        url: 'https://res.cloudinary.com.evil.example/image/upload/look-alike.jpg',
      });
      const oversize = uploadedImage(shop.id, 'oversize', { bytes: MAX_UPLOAD_BYTES + 1 });
      const input = await newInput({ images: [lookAlike, oversize] });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { images: [REJECTED_IMAGE_MESSAGE] } });
      expect(await slugsTitled(input.title)).toEqual([]);
      expect(destroySpy.mock.calls.map(([publicId]) => publicId).sort()).toEqual(
        [lookAlike.publicId, oversize.publicId].sort(),
      );
    });

    it('refuses a photo above the byte ceiling and removes it', async () => {
      const shop = await createShop();
      const oversize = uploadedImage(shop.id, 'oversize', { bytes: MAX_UPLOAD_BYTES + 1 });
      const input = await newInput({ images: [oversize] });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { images: [OVERSIZE_IMAGE_MESSAGE] } });
      expect(await slugsTitled(input.title)).toEqual([]);
      expect(destroySpy.mock.calls).toEqual([[oversize.publicId, { invalidate: true }]]);
    });

    it('logs a failed asset removal with identifiers only and still reports the rejection', async () => {
      const shop = await createShop();
      const rejected = uploadedImage(shop.id, 'cleanup-fails', {
        url: 'ftp://not-allowed.example/image.jpg',
      });
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      destroySpy.mockRejectedValue(new Error('cloudinary unreachable'));

      const outcome = await saveProduct(await newInput({ images: [rejected] }), shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { images: [REJECTED_IMAGE_MESSAGE] } });
      expect(consoleError).toHaveBeenCalledWith('cloudinary image cleanup failed', {
        shopId: shop.id,
        publicId: rejected.publicId,
        code: undefined,
        message: 'cloudinary unreachable',
      });
      consoleError.mockRestore();
    });

    it.each<{ name: string; buildRateId: (shopId: string) => Promise<string> }>([
      {
        name: "another shop's rate",
        buildRateId: async (shopId) => {
          const other = await createShop({ stripeChargesEnabled: true });
          const rate = await createShippingRate({ shopId: other.id });
          // The foreign rate's own shop must differ from the caller's, or the case proves nothing.
          expect(other.id).not.toBe(shopId);
          return rate.id;
        },
      },
      {
        name: "the shop's own archived rate",
        buildRateId: async (shopId) => (await createShippingRate({ shopId, isActive: false })).id,
      },
    ])('refuses $name as a shipping option', async ({ buildRateId }) => {
      const shop = await createShop();
      const rateId = await buildRateId(shop.id);
      const input = await newInput({ shippingRateIds: [rateId] });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { shippingRateIds: [FOREIGN_RATE_MESSAGE] } });
      expect(await slugsTitled(input.title)).toEqual([]);
    });

    it('refuses a category that does not exist', async () => {
      const shop = await createShop();
      const input = await newInput({ categoryId: `missing-${uniqueToken()}` });

      const outcome = await saveProduct(input, shop.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { categoryId: [UNKNOWN_CATEGORY_MESSAGE] } });
      expect(await slugsTitled(input.title)).toEqual([]);
    });
  });

  describe('updating a product', () => {
    it("rewrites the product's own fields and leaves its slug, status and publish time alone", async () => {
      const shop = await createShop();
      const publishedAt = new Date('2026-01-15T10:00:00.000Z');
      const product = await createProduct({
        shopId: shop.id,
        status: 'ACTIVE',
        publishedAt,
        optionNames: ['size'],
      });
      const input = await newInput({ title: `Retitled Piece ${uniqueToken()}`, priceCents: 5900 });

      const saved = savedOf(await saveProduct(input, shop.id, product.id));

      expect(saved).toEqual({ id: product.id, slug: product.slug, status: 'ACTIVE' });
      const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
      expect(row).toMatchObject({
        title: input.title,
        description: input.description,
        categoryId: input.categoryId,
        priceCents: 5900,
        optionNames: ['size'],
        shopId: shop.id,
        slug: product.slug,
        status: 'ACTIVE',
        publishedAt,
      });
    });

    it('reconciles photos by diff and destroys only the dropped asset after the commit', async () => {
      const shop = await createShop();
      const product = await createProduct({ shopId: shop.id, optionNames: ['size'] });
      const kept = await createProductImage({
        productId: product.id,
        position: 0,
        altText: 'Kept photo',
      });
      const moved = await createProductImage({
        productId: product.id,
        position: 2,
        altText: 'Old alt',
      });
      const dropped = await createProductImage({ productId: product.id, position: 3 });
      const added = uploadedImage(shop.id, 'added');
      const input = await newInput({
        images: [
          { publicId: kept.publicId, url: kept.url, position: 0, altText: 'Kept photo' },
          { publicId: moved.publicId, url: moved.url, position: 1, altText: '  New alt  ' },
          added,
        ],
      });

      const saved = savedOf(await saveProduct(input, shop.id, product.id));

      const rows = await testDb.productImage.findMany({
        where: { productId: saved.id },
        orderBy: { position: 'asc' },
      });
      expect(rows.map((row) => row.publicId)).toEqual([
        kept.publicId,
        moved.publicId,
        added.publicId,
      ]);
      // The kept and moved photos keep their rows (an update, not a delete-and-recreate), so an
      // unchanged photo costs no write at all.
      expect(at(rows, 0)).toMatchObject({ id: kept.id, position: 0, altText: 'Kept photo' });
      expect(at(rows, 1)).toMatchObject({
        id: moved.id,
        position: 1,
        altText: 'New alt',
        url: moved.url,
      });
      expect(at(rows, 2)).toMatchObject({
        publicId: added.publicId,
        position: 2,
        altText: null,
      });
      expect(destroySpy.mock.calls).toEqual([[dropped.publicId, { invalidate: true }]]);
    });

    it('keeps a variant row when its option combination is unchanged and swaps the rest', async () => {
      const shop = await createShop();
      const product = await createProduct({ shopId: shop.id, optionNames: ['size'] });
      const medium = await createProductVariant({
        productId: product.id,
        options: { size: 'Medium' },
        priceCents: 4000,
        stock: 9,
      });
      const small = await createProductVariant({
        productId: product.id,
        options: { size: 'Small' },
        priceCents: 3800,
        stock: 4,
      });
      const input = await newInput({
        optionNames: ['size'],
        variants: [
          { options: { size: 'Medium' }, priceCents: 5100, stock: 3, sku: '  MUG-M2  ' },
          { options: { size: 'Large' }, priceCents: 5600, stock: 2 },
        ],
      });

      const saved = savedOf(await saveProduct(input, shop.id, product.id));

      const variants = await testDb.productVariant.findMany({
        where: { productId: saved.id },
        orderBy: { optionKey: 'asc' },
      });
      expect(variants.map((variant) => variant.optionKey)).toEqual(['size=large', 'size=medium']);
      // The unchanged combination keeps its row id, so cart lines pointing at it survive the
      // save while its price, stock and SKU take the seller's new values.
      expect(at(variants, 1)).toMatchObject({
        id: medium.id,
        label: 'Medium',
        options: { size: 'Medium' },
        priceCents: 5100,
        stock: 3,
        sku: 'MUG-M2',
      });
      expect(at(variants, 0)).toMatchObject({
        label: 'Large',
        options: { size: 'Large' },
        priceCents: 5600,
        stock: 2,
        sku: null,
      });
      expect(variants.some((variant) => variant.id === small.id)).toBe(false);
    });

    it('removes a variant sitting in a cart, cascading the cart line away', async () => {
      const shop = await createShop();
      const product = await createProduct({ shopId: shop.id, optionNames: ['size'] });
      const kept = await createProductVariant({
        productId: product.id,
        options: { size: 'Large' },
      });
      const dropped = await createProductVariant({
        productId: product.id,
        options: { size: 'Small' },
      });
      const cartItem = await createCartItem({ variantId: dropped.id, quantity: 2 });
      const input = await newInput({
        optionNames: ['size'],
        variants: [{ options: { size: 'Large' }, priceCents: 5200, stock: 5 }],
      });

      const saved = savedOf(await saveProduct(input, shop.id, product.id));

      // `CartItem.variantId` cascades on delete, so the removal takes the open cart line with it
      // instead of failing on the foreign key.
      const variants = await testDb.productVariant.findMany({
        where: { productId: saved.id },
        select: { id: true },
      });
      expect(variants).toEqual([{ id: kept.id }]);
      expect(await testDb.cartItem.findUnique({ where: { id: cartItem.id } })).toBeNull();
    });

    it("replaces the product's shipping-rate links wholesale", async () => {
      const shop = await createShop();
      const previous = await createShippingRate({ shopId: shop.id, name: 'Previous Standard' });
      const replacement = await createShippingRate({
        shopId: shop.id,
        name: 'Replacement Express',
        speed: 'EXPRESS',
      });
      const product = await createProduct({ shopId: shop.id, optionNames: ['size'] });
      await createProductShippingRate({ productId: product.id, shippingRateId: previous.id });
      const input = await newInput({ shippingRateIds: [replacement.id] });

      const saved = savedOf(await saveProduct(input, shop.id, product.id));

      const links = await testDb.productShippingRate.findMany({ where: { productId: saved.id } });
      expect(links).toEqual([
        expect.objectContaining({
          productId: saved.id,
          shippingRateId: replacement.id,
          shopId: shop.id,
        }),
      ]);

      // Saving with no rates clears the links: the link table has no state of its own.
      const cleared = savedOf(
        await saveProduct(await newInput({ shippingRateIds: [] }), shop.id, product.id),
      );
      expect(await testDb.productShippingRate.findMany({ where: { productId: cleared.id } })).toEqual(
        [],
      );
    });

    it("refuses to update another shop's product or an unknown one", async () => {
      const shop = await createShop();
      const other = await createShop();
      const foreign = await createProduct({ shopId: other.id, optionNames: ['size'] });
      const input = await newInput();

      await expect(saveProduct(input, shop.id, foreign.id)).rejects.toThrow(OwnershipError);
      await expect(saveProduct(input, shop.id, foreign.id)).rejects.toThrow(NOT_FOUND_MESSAGE);
      await expect(saveProduct(input, shop.id, `missing-${uniqueToken()}`)).rejects.toThrow(
        OwnershipError,
      );

      const row = await testDb.product.findUniqueOrThrow({ where: { id: foreign.id } });
      expect(row.title).toBe(foreign.title);
      expect(row.categoryId).toBe(foreign.categoryId);
    });

    it('maps a publicId another product already holds to an images field error and rolls back', async () => {
      const shop = await createShop();
      const holder = await createProduct({ shopId: shop.id, optionNames: ['size'] });
      const taken = await createProductImage({ productId: holder.id });
      const target = await createProduct({ shopId: shop.id, optionNames: ['size'] });
      const dropped = await createProductImage({ productId: target.id, position: 0 });
      const input = await newInput({
        images: [{ publicId: taken.publicId, url: taken.url, position: 0 }],
      });

      const outcome = await saveProduct(input, shop.id, target.id);

      expect(outcome).toEqual({ ok: false, fieldErrors: { images: [DUPLICATE_PHOTO_ROW_MESSAGE] } });
      // The transaction rolled back: the photo this save dropped is still stored, the product's
      // own fields are unchanged, and no asset was destroyed because the row still points at it.
      const remaining = await testDb.productImage.findMany({ where: { productId: target.id } });
      expect(remaining.map((row) => row.publicId)).toEqual([dropped.publicId]);
      expect(destroySpy).not.toHaveBeenCalled();
      const row = await testDb.product.findUniqueOrThrow({ where: { id: target.id } });
      expect(row.title).toBe(target.title);
    });

    it('lets the stock CHECK reject a negative variant and rolls the save back', async () => {
      const shop = await createShop();
      const input = await newInput({
        variants: [{ options: { size: 'Medium' }, priceCents: 4800, stock: -1 }],
      });

      // The database backstop stops a submission that reached the service without a zod parse;
      // it is not one of the mapped field errors, so it propagates instead of returning a form
      // result.
      await expect(saveProduct(input, shop.id)).rejects.toThrow();
      expect(await slugsTitled(input.title)).toEqual([]);
    });
  });
});

describe('setProductStatus', () => {
  it('publishes a draft that has every prerequisite and stamps publishedAt', async () => {
    const shop = await createShop();
    const product = await publishableProduct(shop.id);

    const outcome = advancedOf(await setProductStatus(product.id, 'ACTIVE', shop.id));

    expect(outcome).toMatchObject({
      productId: product.id,
      slug: product.slug,
      status: 'ACTIVE',
      alreadyAdvanced: false,
    });
    expect(outcome.publishedAt).toBeInstanceOf(Date);
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row.status).toBe('ACTIVE');
    expect(row.publishedAt).toEqual(outcome.publishedAt);
  });

  it('refuses to publish with every missing prerequisite in order and writes nothing', async () => {
    const shop = await createShop({ stripeChargesEnabled: false, stripePayoutsEnabled: false });
    const product = await createProduct({
      shopId: shop.id,
      status: 'DRAFT',
      publishedAt: null,
      optionNames: ['size'],
    });

    const outcome = await setProductStatus(product.id, 'ACTIVE', shop.id);

    expect(outcome).toEqual({
      ok: false,
      reason: 'MISSING_PREREQUISITES',
      missingPrerequisites: PUBLISH_PREREQUISITES,
    });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row.status).toBe('DRAFT');
    expect(row.publishedAt).toBeNull();
  });

  it('does not count an archived shipping rate as the shipping prerequisite', async () => {
    const shop = await createShop();
    const product = await publishableProduct(shop.id);
    await testDb.shippingRate.updateMany({ where: { shopId: shop.id }, data: { isActive: false } });

    const outcome = await setProductStatus(product.id, 'ACTIVE', shop.id);

    expect(outcome).toEqual({
      ok: false,
      reason: 'MISSING_PREREQUISITES',
      missingPrerequisites: [at(PUBLISH_PREREQUISITES, 2)],
    });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row.status).toBe('DRAFT');
  });

  it.each<{ name: string; from: 'ACTIVE' | 'ARCHIVED'; message: string }>([
    {
      name: 'an active product to draft',
      from: 'ACTIVE',
      message: 'A active product cannot be moved to draft.',
    },
    {
      name: 'an archived product to draft',
      from: 'ARCHIVED',
      message: 'A archived product cannot be moved to draft.',
    },
  ])('refuses $name as an invalid transition', async ({ from, message }) => {
    const shop = await createShop();
    const publishedAt = new Date('2026-02-01T00:00:00.000Z');
    const product = await createProduct({
      shopId: shop.id,
      status: from,
      publishedAt,
      optionNames: ['size'],
    });

    const outcome = await setProductStatus(product.id, 'DRAFT', shop.id);

    expect(outcome).toEqual({ ok: false, reason: 'INVALID_TRANSITION', message });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row).toMatchObject({ status: from, publishedAt });
  });

  it('archives a draft without stamping a publish time', async () => {
    const shop = await createShop();
    const product = await createProduct({
      shopId: shop.id,
      status: 'DRAFT',
      publishedAt: null,
      optionNames: ['size'],
    });

    const outcome = advancedOf(await setProductStatus(product.id, 'ARCHIVED', shop.id));

    expect(outcome).toMatchObject({ status: 'ARCHIVED', publishedAt: null, alreadyAdvanced: false });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row).toMatchObject({ status: 'ARCHIVED', publishedAt: null });
  });

  it('keeps the original publish time when an archived product is republished', async () => {
    const shop = await createShop();
    const publishedAt = new Date('2026-01-20T08:30:00.000Z');
    const product = await publishableProduct(shop.id, { status: 'ARCHIVED', publishedAt });

    const outcome = advancedOf(await setProductStatus(product.id, 'ACTIVE', shop.id));

    expect(outcome).toMatchObject({ status: 'ACTIVE', publishedAt, alreadyAdvanced: false });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row).toMatchObject({ status: 'ACTIVE', publishedAt });
  });

  it('archives a published product and preserves its publish time', async () => {
    const shop = await createShop();
    const publishedAt = new Date('2026-01-21T09:00:00.000Z');
    const product = await publishableProduct(shop.id, { status: 'ACTIVE', publishedAt });

    const outcome = advancedOf(await setProductStatus(product.id, 'ARCHIVED', shop.id));

    expect(outcome).toMatchObject({ status: 'ARCHIVED', publishedAt, alreadyAdvanced: false });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row).toMatchObject({ status: 'ARCHIVED', publishedAt });
  });

  it.each<{ status: ProductStatus; publishedAt: Date | null }>([
    { status: 'DRAFT', publishedAt: null },
    { status: 'ACTIVE', publishedAt: new Date('2026-01-22T12:00:00.000Z') },
  ])('treats a repeat of $status as an already-advanced no-op', async ({ status, publishedAt }) => {
    const shop = await createShop();
    const product = await createProduct({
      shopId: shop.id,
      status,
      publishedAt,
      optionNames: ['size'],
    });

    const outcome = advancedOf(await setProductStatus(product.id, status, shop.id));

    expect(outcome).toMatchObject({ status, publishedAt, alreadyAdvanced: true });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row).toMatchObject({ status, publishedAt });
  });

  it("refuses to move another shop's product or an unknown one", async () => {
    const shop = await createShop();
    const other = await createShop();
    const foreign = await publishableProduct(other.id);

    await expect(setProductStatus(foreign.id, 'ACTIVE', shop.id)).rejects.toThrow(OwnershipError);
    await expect(setProductStatus(foreign.id, 'ACTIVE', shop.id)).rejects.toThrow(NOT_FOUND_MESSAGE);
    await expect(setProductStatus(`missing-${uniqueToken()}`, 'ARCHIVED', shop.id)).rejects.toThrow(
      OwnershipError,
    );

    const row = await testDb.product.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(row).toMatchObject({ status: 'DRAFT', publishedAt: null });
  });

  it('reports alreadyAdvanced when a concurrent change wins the guarded update', async () => {
    const shop = await createShop();
    const product = await publishableProduct(shop.id);
    // Another request moved the row between this call's read and its write, so the prior-status
    // predicate matches nothing and the update reports a zero count.
    productHooks.updateMany = async () => ({ count: 0 });

    const outcome = advancedOf(await setProductStatus(product.id, 'ACTIVE', shop.id));

    // The re-read row still holds DRAFT, so the outcome reports what the row actually holds
    // rather than claiming the status this call asked for.
    expect(outcome).toMatchObject({
      productId: product.id,
      slug: product.slug,
      status: 'DRAFT',
      publishedAt: null,
      alreadyAdvanced: true,
    });
    const row = await testDb.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(row.status).toBe('DRAFT');
  });

  it('raises OwnershipError when the row disappears before the guarded update re-reads it', async () => {
    const shop = await createShop();
    const product = await publishableProduct(shop.id);
    productHooks.updateMany = async () => ({ count: 0 });
    let reads = 0;
    productHooks.findFirst = async (args) => {
      reads += 1;
      return reads === 1 ? testDb.product.findFirst(args) : null;
    };

    await expect(setProductStatus(product.id, 'ACTIVE', shop.id)).rejects.toThrow(OwnershipError);
    expect(reads).toBe(2);
  });
});
