import { Prisma, ProductStatus } from '@prisma/client';

import { destroyShopImage } from '@/lib/cloudinary';
import { MAX_PRODUCT_IMAGES, MAX_UPLOAD_BYTES } from '@/lib/constants';
import { OwnershipError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import type { ProductFormInput, ProductImageInput } from '@/lib/validations/product';
import { buildVariants, VariantMatrixError, type BuiltVariant } from '@/server/products/variants';
import { getShopCapabilities, listShippingRates } from '@/server/shops/queries';

/**
 * The catalogue's write side: creating and editing a product with its photos,
 * variants and shipping-rate links, and moving a product between `DRAFT`,
 * `ACTIVE` and `ARCHIVED` under the publish rules.
 *
 * `shopId` always arrives from the seller's session guard and is never read from
 * the input; every read and write below carries it inside the `where` clause, so
 * another seller's product resolves to nothing and surfaces as `OwnershipError`,
 * indistinguishable from a missing id.
 *
 * This module owns `Product`, `ProductImage`, `ProductVariant` and
 * `ProductShippingRate`, reads `Category` without ever writing it, and reaches
 * `Shop` and `ShippingRate` only through the shops domain's queries. Prices
 * arrive as integer cents from the validation boundary and no money is computed
 * here — that is `src/server/pricing`. Nothing in this module is a Server Action
 * or renders: `src/server/products/actions.ts` parses the form, calls in here and
 * owns cache revalidation.
 */

/** A form-level field error map keyed by the form field name (zod `flatten().fieldErrors` shape). */
export type ProductFieldErrors = Record<string, string[]>;

/** One prerequisite that blocks publishing (0.6.2, 0.6.3). */
export type PublishPrerequisite = 'IMAGE' | 'VARIANT' | 'SHIPPING_RATE' | 'STRIPE_CHARGES_DISABLED';

/** A missing publish prerequisite with the sentence an Alert can render verbatim. */
export interface MissingPrerequisite {
  code: PublishPrerequisite;
  message: string;
}

/** A product written by `saveProduct`. */
export interface SavedProduct {
  id: string;
  slug: string;
  status: ProductStatus;
}

/** The result of `saveProduct`: field errors for form validation failures, a saved product otherwise. */
export type SaveProductOutcome =
  | { ok: true; product: SavedProduct }
  | { ok: false; fieldErrors: ProductFieldErrors; message?: string };

/** The result of `setProductStatus`. */
export type SetProductStatusOutcome =
  | {
      ok: true;
      productId: string;
      slug: string;
      status: ProductStatus;
      publishedAt: Date | null;
      alreadyAdvanced: boolean;
    }
  | { ok: false; reason: 'MISSING_PREREQUISITES'; missingPrerequisites: MissingPrerequisite[] }
  | { ok: false; reason: 'INVALID_TRANSITION'; message: string };

// ---------------------------------------------------------------------------
// Messages
//
// Each sentence is the text a form field error or a publish Alert renders as-is,
// so they are written for a seller rather than for a log.
// ---------------------------------------------------------------------------

const NOT_FOUND_MESSAGE = 'Product not found for this shop.';
const FOREIGN_IMAGE_MESSAGE = 'That upload does not belong to your shop. Upload the photo again.';
const DUPLICATE_IMAGE_MESSAGE = 'The same photo is listed twice. Remove the duplicate and save again.';
const REJECTED_IMAGE_MESSAGE = 'That photo could not be accepted and was removed. Upload it again.';
const OVERSIZE_IMAGE_MESSAGE = `A photo is larger than ${
  MAX_UPLOAD_BYTES / (1024 * 1024)
} MB and was removed. Upload a smaller image.`;
const FOREIGN_RATE_MESSAGE = "That shipping rate is not one of your shop's active rates.";
const UNKNOWN_CATEGORY_MESSAGE = 'Choose a category.';
const SLUG_CONFLICT_MESSAGE = 'Could not build a unique product URL from that title.';
const DUPLICATE_PHOTO_ROW_MESSAGE = 'One of those photos is already used by another product. Upload it again.';
const DUPLICATE_VARIANT_MESSAGE = 'Two variants share the same option combination.';
const VARIANT_IN_CART_MESSAGE =
  "A variant you removed is still in a customer's cart. Try again later.";

// ---------------------------------------------------------------------------
// Photo validation
//
// The two URL shapes `uploadedAssetSchema` accepts are re-checked here because
// this service is also called directly — by tests and scripts — with no zod parse
// in front of it: a Cloudinary delivery URL, and the `/seed/<name>.svg`
// placeholder the seeded catalogue ships. Both patterns are anchored, so another
// host, a look-alike such as `res.cloudinary.com.evil.example`, or a non-https
// URL is refused, and a stored URL can only address a host `next.config.mjs`
// permits.
// ---------------------------------------------------------------------------

const CLOUDINARY_DELIVERY_URL_PATTERN =
  /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_-]+\/image\/upload\/\S+$/;
const SEEDED_ASSET_URL_PATTERN = /^\/seed\/[a-z0-9-]+\.svg$/;

/** Outcome of validating the submitted photo set before any row is written. */
type ImageValidation = { ok: true } | { ok: false; fieldErrors: ProductFieldErrors };

/**
 * True when `publicId` addresses an asset inside `shopId`'s own folder.
 *
 * Mirrors the check `destroyShopImage` makes, so a foreign asset is refused before
 * any Cloudinary call and can never be persisted on a product: a `publicId` that
 * is the folder itself, carries a `..` segment or names another shop's prefix is
 * not the caller's (the tenant boundary of GHSA-h5x8-xp6m-x6q4).
 */
function isOwnedPublicId(shopId: string, publicId: string): boolean {
  const prefix = `shops/${shopId}/`;
  return (
    publicId.length > prefix.length && publicId.startsWith(prefix) && !publicId.includes('..')
  );
}

/** Trims an optional alt text and stores `null` for a blank value. */
function normalizeAltText(altText: string | undefined): string | null {
  const trimmed = typeof altText === 'string' ? altText.trim() : '';
  return trimmed === '' ? null : trimmed;
}

/**
 * Describes why one of the shop's own photos cannot be accepted, or `null` when it
 * can. A foreign `publicId` never reaches this check: it is refused earlier, so no
 * rejection here can lead to a call against another tenant's folder.
 *
 * The uploads domain expects this service to re-enforce the byte ceiling on every
 * submitted asset. `uploadedAssetSchema` carries an optional `bytes` value bounded
 * at `MAX_UPLOAD_BYTES`, so a value that reaches here is checked again; the check
 * can only run when `bytes` is present, because the sanctioned Cloudinary surface
 * is `api_sign_request` plus `uploader.destroy` and reading an asset's size back
 * would need `cloudinary.api.resource`, which is deliberately not called. When
 * `bytes` is absent the ceiling rests on `image-uploader.tsx`, which enforces
 * `MAX_UPLOAD_BYTES` before uploading — Cloudinary has no per-preset byte cap, so
 * the signature endpoint cannot enforce it either.
 */
function describeImageRejection(image: ProductImageInput): string | null {
  if (
    !CLOUDINARY_DELIVERY_URL_PATTERN.test(image.url) &&
    !SEEDED_ASSET_URL_PATTERN.test(image.url)
  ) {
    return REJECTED_IMAGE_MESSAGE;
  }
  if (image.bytes !== undefined && image.bytes > MAX_UPLOAD_BYTES) {
    return OVERSIZE_IMAGE_MESSAGE;
  }
  return null;
}

/**
 * Destroys the Cloudinary assets behind the given public ids, swallowing and
 * logging a failure.
 *
 * `destroyShopImage` refuses any id outside `shops/<shopId>/`, so each call is
 * safe by construction. A failure is logged with identifiers, the error code and
 * the message only — never a secret or a provider payload — and the caller carries
 * on: a photo that could not be deleted leaves an orphan asset, which is the
 * documented gap with no reaper, whereas failing the save or the rejection would
 * leave the seller with no clear next step.
 */
async function destroyImagesQuietly(shopId: string, publicIds: readonly string[]): Promise<void> {
  for (const publicId of publicIds) {
    try {
      await destroyShopImage(shopId, publicId);
    } catch (error) {
      console.error('cloudinary image cleanup failed', {
        shopId,
        publicId,
        code: (error as { code?: string }).code,
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }
}

/**
 * Validates the photo set a seller submits, before any database work.
 *
 * The order of the checks decides what a rejection may touch. The count check and
 * the ownership check destroy nothing — the seller can drop the extras and save
 * again, and a foreign asset must never be touched at all. Only an asset that is
 * this shop's own yet unusable (an unacceptable URL, or a byte size above the cap)
 * is removed, best effort, before the rejection returns.
 */
async function validateImages(
  images: readonly ProductImageInput[],
  shopId: string,
): Promise<ImageValidation> {
  if (images.length > MAX_PRODUCT_IMAGES) {
    return {
      ok: false,
      fieldErrors: { images: [`A product can show at most ${MAX_PRODUCT_IMAGES} photos.`] },
    };
  }

  for (const image of images) {
    if (!isOwnedPublicId(shopId, image.publicId)) {
      return { ok: false, fieldErrors: { images: [FOREIGN_IMAGE_MESSAGE] } };
    }
  }

  const publicIds = new Set(images.map((image) => image.publicId));
  if (publicIds.size !== images.length) {
    return { ok: false, fieldErrors: { images: [DUPLICATE_IMAGE_MESSAGE] } };
  }

  const rejectedPublicIds: string[] = [];
  let firstMessage: string | null = null;
  for (const image of images) {
    const rejection = describeImageRejection(image);
    if (rejection !== null) {
      firstMessage ??= rejection;
      rejectedPublicIds.push(image.publicId);
    }
  }

  if (firstMessage !== null) {
    await destroyImagesQuietly(shopId, rejectedPublicIds);
    return { ok: false, fieldErrors: { images: [firstMessage] } };
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Slug derivation
// ---------------------------------------------------------------------------

/** Longest base slug derived from a title, before a uniqueness suffix is appended. */
const MAX_SLUG_LENGTH = 60;

/** Highest numeric suffix (`-2` … `-6`) tried before falling back to a random one. */
const MAX_SLUG_SUFFIX = 6;

/**
 * Derives a URL slug from a product title: lowercased, every run of characters
 * outside `[a-z0-9]` collapsed to a single `-`, trimmed of leading and trailing
 * `-`, capped at {@link MAX_SLUG_LENGTH}, and `product` when nothing is left.
 */
function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
  return slug === '' ? 'product' : slug;
}

/**
 * Picks a slug no other product holds: the title's base slug, then `-2` … `-6`,
 * then a random suffix. `Product.slug` stays unique in the database and that index
 * is the race backstop for two creations that choose the same candidate at once,
 * which `saveProduct` maps to a title field error.
 */
async function uniqueProductSlug(tx: Prisma.TransactionClient, title: string): Promise<string> {
  const base = slugifyTitle(title);
  const candidates = [base];
  for (let suffix = 2; suffix <= MAX_SLUG_SUFFIX; suffix += 1) {
    candidates.push(`${base}-${suffix}`);
  }

  const taken = await tx.product.findMany({
    where: { slug: { in: candidates } },
    select: { slug: true },
  });
  const takenSlugs = new Set(taken.map((row) => row.slug));
  const free = candidates.find((candidate) => !takenSlugs.has(candidate));
  if (free !== undefined) {
    return free;
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

// ---------------------------------------------------------------------------
// Write-failure mapping
// ---------------------------------------------------------------------------

/**
 * Internal signal that deleting a variant the seller removed tripped the cart's
 * foreign key. Thrown inside the transaction so the whole save rolls back, then
 * mapped to a variants field error outside it.
 */
class VariantInCartError extends Error {
  constructor() {
    super('A removed variant is still referenced by a cart item.');
    this.name = 'VariantInCartError';
  }
}

/** Flattens Prisma's `meta.target` — a field list or a constraint name — into one string. */
function uniqueTargetText(error: Prisma.PrismaClientKnownRequestError): string {
  const meta = error.meta as Record<string, unknown> | undefined;
  const target = meta?.target;
  if (Array.isArray(target)) {
    return target.map((part) => String(part)).join(' ');
  }
  return typeof target === 'string' ? target : '';
}

/**
 * Turns a unique-constraint violation from a product write into the field error
 * the form renders, or `null` when the failure is something else and must
 * propagate. `Product.slug`, `ProductImage.publicId` and
 * `ProductVariant(productId, optionKey)` are the only unique keys a write here can
 * collide on.
 */
function fieldErrorsForUniqueViolation(error: unknown): ProductFieldErrors | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return null;
  }
  const target = uniqueTargetText(error);
  if (target.includes('slug')) {
    return { title: [SLUG_CONFLICT_MESSAGE] };
  }
  if (target.includes('publicId')) {
    return { images: [DUPLICATE_PHOTO_ROW_MESSAGE] };
  }
  if (target.includes('optionKey')) {
    return { variants: [DUPLICATE_VARIANT_MESSAGE] };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Saving a product
// ---------------------------------------------------------------------------

/** One submitted photo, normalized into the row shape both save paths write. */
interface PreparedImage {
  publicId: string;
  url: string;
  width: number | null;
  height: number | null;
  position: number;
  altText: string | null;
}

/** The stored photo fields reconciliation compares a submission against. */
interface ExistingImageRow {
  publicId: string;
  position: number;
  altText: string | null;
}

/** The per-variant columns both the create and the update path write. */
interface VariantWriteFields {
  label: string;
  options: Prisma.InputJsonValue;
  priceCents: number;
  stock: number;
  sku: string | null;
}

/** Maps one built variant onto the writable columns of a `ProductVariant` row. */
function variantFields(variant: BuiltVariant): VariantWriteFields {
  return {
    label: variant.label,
    options: variant.options as Prisma.InputJsonValue,
    priceCents: variant.priceCents,
    stock: variant.stock,
    sku: variant.sku,
  };
}

/**
 * Brings a product's photo rows in line with the submitted set and returns the
 * public ids that are no longer referenced, for the caller to destroy after commit.
 *
 * Photos are reconciled by diff rather than deleted and recreated: `publicId` is
 * globally unique, so a recreate inside one transaction can collide with the row it
 * has just removed. New photos go in with one `createMany`, and a stored row is
 * updated only when its `position` or `altText` actually changed, so an unchanged
 * photo costs no write while the transaction holds the instance's only pooled
 * connection.
 */
async function reconcileImages(
  tx: Prisma.TransactionClient,
  productId: string,
  images: readonly PreparedImage[],
  existingImages: readonly ExistingImageRow[],
): Promise<string[]> {
  const submittedPublicIds = new Set(images.map((image) => image.publicId));
  const existingByPublicId = new Map(
    existingImages.map((image) => [image.publicId, image] as const),
  );
  const removedPublicIds = existingImages
    .map((image) => image.publicId)
    .filter((publicId) => !submittedPublicIds.has(publicId));
  if (removedPublicIds.length > 0) {
    await tx.productImage.deleteMany({
      where: { productId, publicId: { in: removedPublicIds } },
    });
  }

  const created: PreparedImage[] = [];
  const changed: PreparedImage[] = [];
  for (const image of images) {
    const current = existingByPublicId.get(image.publicId);
    if (current === undefined) {
      created.push(image);
    } else if (current.position !== image.position || current.altText !== image.altText) {
      changed.push(image);
    }
  }

  if (created.length > 0) {
    await tx.productImage.createMany({
      data: created.map((image) => ({ productId, ...image })),
    });
  }

  for (const image of changed) {
    await tx.productImage.updateMany({
      where: { productId, publicId: image.publicId },
      data: { position: image.position, altText: image.altText },
    });
  }

  return removedPublicIds;
}

/**
 * Upserts each submitted variant on its canonical key and removes the variants the
 * seller dropped.
 *
 * The upsert keeps a variant's row id — and with it every cart line pointing at it
 * — while picking up the seller's new price, stock and label. The submitted matrix
 * is bounded by `MAX_PRODUCT_VARIANTS`, so the rows written here are few.
 */
async function upsertVariants(
  tx: Prisma.TransactionClient,
  productId: string,
  builtVariants: readonly BuiltVariant[],
  existingOptionKeys: readonly string[],
): Promise<void> {
  for (const variant of builtVariants) {
    const fields = variantFields(variant);
    await tx.productVariant.upsert({
      where: { productId_optionKey: { productId, optionKey: variant.optionKey } },
      create: { productId, optionKey: variant.optionKey, ...fields },
      update: fields,
    });
  }

  const keptOptionKeys = builtVariants.map((variant) => variant.optionKey);
  const keptKeySet = new Set(keptOptionKeys);
  const hasRemovedVariant = existingOptionKeys.some((optionKey) => !keptKeySet.has(optionKey));
  if (!hasRemovedVariant) {
    return;
  }

  // `OrderItem.variantId` is a loose reference with no foreign key, so purchase
  // history survives the removal; `CartItem.variantId` is a real foreign key
  // declared `onDelete: Cascade`, so a removed variant also leaves open carts.
  // The catch keeps a schema that switched that link to Restrict from surfacing
  // a raw Prisma failure: the save rolls back and the seller is told to retry.
  try {
    await tx.productVariant.deleteMany({
      where: { productId, optionKey: { notIn: keptOptionKeys } },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      throw new VariantInCartError();
    }
    throw error;
  }
}

/**
 * Replaces a product's shipping-rate links wholesale; the link table has no state of its own.
 *
 * Each link carries the shop id its composite foreign keys reconcile: `(productId, shopId)`
 * must name this shop's own product and `(shippingRateId, shopId)` this shop's own rate, so
 * the database refuses a link to another shop's rate rather than trusting the caller.
 */
async function replaceShippingRateLinks(
  tx: Prisma.TransactionClient,
  productId: string,
  shopId: string,
  shippingRateIds: readonly string[],
): Promise<void> {
  await tx.productShippingRate.deleteMany({ where: { productId } });
  if (shippingRateIds.length > 0) {
    await tx.productShippingRate.createMany({
      data: shippingRateIds.map((shippingRateId) => ({ productId, shippingRateId, shopId })),
    });
  }
}

/**
 * Creates a product, or updates one belonging to `shopId`, with its photos,
 * variants and shipping-rate links in one transaction.
 *
 * `shopId` is the shop the caller's session guard resolved and no shop id is read
 * from `input`. A new product is always `DRAFT`: the form carries no status field,
 * and publishing is `setProductStatus`'s job with its prerequisite checks. On
 * update the slug is left untouched, because `/products/[slug]` is the listing's
 * public address.
 *
 * Returns field errors for everything the seller can fix, and throws
 * `OwnershipError` when `productId` names a product this shop does not own.
 */
export async function saveProduct(
  input: ProductFormInput,
  shopId: string,
  productId?: string,
): Promise<SaveProductOutcome> {
  let builtVariants: BuiltVariant[];
  try {
    builtVariants = buildVariants(input.optionNames, input.variants);
  } catch (error) {
    if (error instanceof VariantMatrixError) {
      return { ok: false, fieldErrors: { variants: [error.message] } };
    }
    throw error;
  }

  const imageValidation = await validateImages(input.images, shopId);
  if (!imageValidation.ok) {
    return imageValidation;
  }

  // The shops domain owns `ShippingRate`, so the seller's options are read through
  // its query rather than by querying the table here; only an active rate of this
  // shop may be attached, and an empty list is allowed on an unpublished draft.
  const shippingRateIds = [...new Set(input.shippingRateIds)];
  const activeRates = await listShippingRates(shopId, { activeOnly: true });
  const activeRateIds = new Set(activeRates.map((rate) => rate.id));
  if (shippingRateIds.some((rateId) => !activeRateIds.has(rateId))) {
    return { ok: false, fieldErrors: { shippingRateIds: [FOREIGN_RATE_MESSAGE] } };
  }

  // `Category` is seeded and has no mutation surface; this is the catalogue's own
  // read so the product write never reaches into another domain's module.
  const category = await prisma.category.findUnique({
    where: { id: input.categoryId },
    select: { id: true },
  });
  if (category === null) {
    return { ok: false, fieldErrors: { categoryId: [UNKNOWN_CATEGORY_MESSAGE] } };
  }

  const images: PreparedImage[] = input.images.map((image, index) => ({
    publicId: image.publicId,
    url: image.url,
    width: image.width ?? null,
    height: image.height ?? null,
    position: image.position ?? index,
    altText: normalizeAltText(image.altText),
  }));

  // Filled by the update path only. The assets are destroyed once the transaction
  // has committed, so the database can never point at a photo already deleted.
  let removedPublicIds: string[] = [];

  let saved: SavedProduct;
  try {
    saved = await prisma.$transaction(async (tx): Promise<SavedProduct> => {
      if (productId === undefined) {
        const slug = await uniqueProductSlug(tx, input.title);
        // One INSERT per relation through nested `createMany`, rather than one per
        // row inside a transaction that holds the instance's only pooled connection.
        return tx.product.create({
          data: {
            shopId,
            categoryId: input.categoryId,
            slug,
            title: input.title,
            description: input.description,
            priceCents: input.priceCents,
            currency: 'USD',
            status: ProductStatus.DRAFT,
            optionNames: input.optionNames,
            images: images.length > 0 ? { createMany: { data: images } } : undefined,
            variants: {
              createMany: {
                data: builtVariants.map((variant) => ({
                  optionKey: variant.optionKey,
                  ...variantFields(variant),
                })),
              },
            },
            shippingRates:
              shippingRateIds.length > 0
                ? {
                    createMany: {
                      data: shippingRateIds.map((shippingRateId) => ({ shippingRateId })),
                    },
                  }
                : undefined,
          },
          select: { id: true, slug: true, status: true },
        });
      }

      // Ownership is a predicate in the read: another shop's product reads back as
      // `null`, which is reported exactly like an id that does not exist.
      const existing = await tx.product.findFirst({
        where: { id: productId, shopId },
        select: {
          id: true,
          slug: true,
          publishedAt: true,
          status: true,
          images: { select: { publicId: true, position: true, altText: true } },
          variants: { select: { optionKey: true } },
        },
      });
      if (existing === null) {
        throw new OwnershipError(NOT_FOUND_MESSAGE);
      }

      const { count } = await tx.product.updateMany({
        where: { id: productId, shopId },
        data: {
          title: input.title,
          description: input.description,
          categoryId: input.categoryId,
          priceCents: input.priceCents,
          optionNames: input.optionNames,
        },
      });
      if (count === 0) {
        throw new OwnershipError(NOT_FOUND_MESSAGE);
      }

      removedPublicIds = await reconcileImages(tx, productId, images, existing.images);
      await upsertVariants(
        tx,
        productId,
        builtVariants,
        existing.variants.map((variant) => variant.optionKey),
      );
      await replaceShippingRateLinks(tx, productId, shopId, shippingRateIds);

      return { id: existing.id, slug: existing.slug, status: existing.status };
    });
  } catch (error) {
    if (error instanceof VariantInCartError) {
      return { ok: false, fieldErrors: { variants: [VARIANT_IN_CART_MESSAGE] } };
    }
    const uniqueViolation = fieldErrorsForUniqueViolation(error);
    if (uniqueViolation !== null) {
      return { ok: false, fieldErrors: uniqueViolation };
    }
    throw error;
  }

  if (removedPublicIds.length > 0) {
    await destroyImagesQuietly(shopId, removedPublicIds);
  }

  return { ok: true, product: saved };
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

/**
 * The status moves a seller may make. `ACTIVE → DRAFT` and `ARCHIVED → DRAFT` do
 * not exist: a listing that has been live is archived, never returned to draft.
 */
const ALLOWED_TRANSITIONS: Record<ProductStatus, readonly ProductStatus[]> = {
  [ProductStatus.DRAFT]: [ProductStatus.ACTIVE, ProductStatus.ARCHIVED],
  [ProductStatus.ACTIVE]: [ProductStatus.ARCHIVED],
  [ProductStatus.ARCHIVED]: [ProductStatus.ACTIVE],
};

/**
 * Moves one of the caller's products between `DRAFT`, `ACTIVE` and `ARCHIVED`.
 *
 * Publishing (`→ ACTIVE`) is refused, with nothing written, until the product has
 * a photo, a variant, at least one assigned active shipping rate and a shop whose
 * Connect account reports `charges_enabled`; every missing condition is returned so
 * the form can list them all at once. Repeating the current status is a no-op, and
 * a guarded `updateMany` makes a concurrent advance report `alreadyAdvanced` rather
 * than moving the row backwards. `publishedAt` is stamped on first publish only.
 *
 * @throws {OwnershipError} when `productId` names a product `shopId` does not own.
 */
export async function setProductStatus(
  productId: string,
  status: ProductStatus,
  shopId: string,
): Promise<SetProductStatusOutcome> {
  const product = await prisma.product.findFirst({
    where: { id: productId, shopId },
    select: {
      id: true,
      slug: true,
      status: true,
      publishedAt: true,
      _count: { select: { images: true, variants: true } },
      // The relation filter is what makes an assigned-but-archived rate not count.
      shippingRates: {
        where: { shippingRate: { isActive: true } },
        select: { shippingRateId: true },
        take: 1,
      },
    },
  });

  if (product === null) {
    throw new OwnershipError(NOT_FOUND_MESSAGE);
  }

  const current = product.status;
  if (current === status) {
    return {
      ok: true,
      productId: product.id,
      slug: product.slug,
      status,
      publishedAt: product.publishedAt,
      alreadyAdvanced: true,
    };
  }

  if (!ALLOWED_TRANSITIONS[current].includes(status)) {
    return {
      ok: false,
      reason: 'INVALID_TRANSITION',
      message: `A ${current.toLowerCase()} product cannot be moved to ${status.toLowerCase()}.`,
    };
  }

  if (status === ProductStatus.ACTIVE) {
    const missingPrerequisites: MissingPrerequisite[] = [];
    if (product._count.images === 0) {
      missingPrerequisites.push({ code: 'IMAGE', message: 'Add at least one photo before publishing.' });
    }
    if (product._count.variants === 0) {
      missingPrerequisites.push({
        code: 'VARIANT',
        message: 'Add at least one variant before publishing.',
      });
    }
    if (product.shippingRates.length === 0) {
      missingPrerequisites.push({
        code: 'SHIPPING_RATE',
        message: 'Attach at least one active shipping rate before publishing.',
      });
    }

    // The capability flags are maintained by the `account.updated` webhook and read
    // through the shops domain, never by querying `Shop` here.
    const capabilities = await getShopCapabilities(shopId);
    if (capabilities?.stripeChargesEnabled !== true) {
      missingPrerequisites.push({
        code: 'STRIPE_CHARGES_DISABLED',
        message: 'Connect Stripe and enable charges before publishing products.',
      });
    }

    if (missingPrerequisites.length > 0) {
      return { ok: false, reason: 'MISSING_PREREQUISITES', missingPrerequisites };
    }
  }

  const firstPublish = status === ProductStatus.ACTIVE && product.publishedAt === null;
  const nextPublishedAt = firstPublish ? new Date() : product.publishedAt;
  const data: Prisma.ProductUpdateManyMutationInput = firstPublish
    ? { status, publishedAt: nextPublishedAt }
    : { status };

  // The prior status is a predicate, so a concurrent change makes this a zero-count
  // no-op instead of overwriting whatever the other request decided.
  const { count } = await prisma.product.updateMany({
    where: { id: productId, shopId, status: current },
    data,
  });

  if (count === 0) {
    const row = await prisma.product.findFirst({
      where: { id: productId, shopId },
      select: { status: true, publishedAt: true },
    });
    if (row === null) {
      throw new OwnershipError(NOT_FOUND_MESSAGE);
    }
    return {
      ok: true,
      productId,
      slug: product.slug,
      status: row.status,
      publishedAt: row.publishedAt,
      alreadyAdvanced: true,
    };
  }

  return {
    ok: true,
    productId,
    slug: product.slug,
    status,
    publishedAt: nextPublishedAt,
    alreadyAdvanced: false,
  };
}

