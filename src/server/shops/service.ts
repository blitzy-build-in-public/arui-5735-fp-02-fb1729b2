import { Prisma } from '@prisma/client';

import { MAX_SHIPPING_RATES_PER_SHOP } from '@/lib/constants';
import { prisma } from '@/lib/prisma';
import type {
  CreateShopInput,
  ShippingRateInput,
  UpdateShopSettingsInput,
} from '@/lib/validations/shop';
import type { AuthUser } from '@/server/auth/guards';

/**
 * The shop domain's write side: creating a seller's shop, saving its storefront settings and
 * managing the shipping rates its products opt into.
 *
 * Ownership arrives as a value the caller's guard already resolved — the `AuthUser`, or the
 * `SellerSession` extending it, that an action obtained from `requireUser` or `requireSeller`,
 * plus the `shopId` such a session carries — and is never read from the input. Every `where`
 * clause below therefore puts `ownerId` or `shopId` inside the query, so another caller's shop or
 * rate matches no row and resolves to nothing.
 *
 * This module owns `Shop` and `ShippingRate`. It writes no Connect column (`stripeAccountId`,
 * `stripeChargesEnabled`, `stripePayoutsEnabled` belong to onboarding and the `account.updated`
 * webhook) and destroys no Cloudinary asset: replacing or clearing a banner or logo overwrites or
 * nulls the shop's own columns and leaves the stored asset alone, because orphan-asset reaping is
 * out of scope.
 *
 * Nothing here re-validates and nothing computes money: `src/lib/validations/shop.ts` has
 * already parsed the input — the slug pattern, the `about` bound, `minDays <= maxDays` and the
 * integer-cents price floor — so a value that reaches these functions is typed and trusted. None
 * of these functions is a Server Action and none renders: `src/server/shops/actions.ts` parses
 * the form, calls in here and owns cache revalidation.
 */

/** A form-level field error map keyed by the form field name (zod `flatten().fieldErrors` shape). */
export type FieldErrors = Record<string, string[]>;

/**
 * The result of a shop write: `{ ok: true }` for a committed change, or the refusal a form
 * renders — a field error, a form-level sentence, or both when both are meaningful.
 *
 * Every refusal here is returned rather than thrown. These five failures — slug taken, no shop
 * for this caller, no such rate, a rate a published product still offers, a shop already at its
 * shipping-option ceiling — are outcomes the seller acts on, so they carry the sentence the page
 * shows instead of an error the boundary would log as a fault. A successful write returns nothing:
 * the pages re-read through `src/server/shops/queries.ts` after revalidation.
 */
export type ShopWriteResult =
  | { ok: true }
  | { ok: false; fieldErrors?: FieldErrors; message?: string };

// ---------------------------------------------------------------------------
// Messages
//
// Each sentence is rendered verbatim in a form field error or an Alert, so it is
// written for a seller rather than for a log.
// ---------------------------------------------------------------------------

const ALREADY_HAS_SHOP_MESSAGE = 'You already have a shop.';
const SLUG_TAKEN_MESSAGE = 'That shop address is already taken.';
const SHOP_NOT_FOUND_MESSAGE = 'Shop not found.';
const SHIPPING_RATE_NOT_FOUND_MESSAGE = 'Shipping option not found.';
const SHIPPING_RATE_IN_USE_MESSAGE =
  'This shipping option is still offered by a published product. Remove it from that product or archive the product first.';
// Built from the ceiling constant so the number the seller reads and the number the create branch
// enforces cannot drift apart.
const SHIPPING_RATE_LIMIT_MESSAGE = `A shop can list at most ${MAX_SHIPPING_RATES_PER_SHOP} shipping options.`;

// ---------------------------------------------------------------------------
// Unique-constraint mapping
// ---------------------------------------------------------------------------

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
 * True when Prisma refused a write because a unique index was already held. `Shop.slug` and
 * `Shop.ownerId` are the only unique keys a write here can collide on, and the pre-check ahead of
 * each write is what turns the ordinary case into a refusal before the insert is attempted; this
 * predicate covers the losing side of a race between two submissions.
 */
function isUniqueViolation(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

// ---------------------------------------------------------------------------
// Creating a shop
// ---------------------------------------------------------------------------

/**
 * Creates a shop owned by the signed-in caller and promotes a `BUYER` account to `SELLER`.
 *
 * Runs on `/seller/onboarding`, the one seller-prefixed route a shopless signed-in account may
 * open, so the caller may be any active account: a buyer creating its first shop, a seller
 * re-submitting the form, or an administrator who also wants to sell.
 */
export async function createShop(
  input: CreateShopInput,
  user: AuthUser,
): Promise<ShopWriteResult> {
  // Both pre-checks run before the insert and each reads only the unique index's own column: a
  // seller owns one shop, and a shop address is one shop's public URL. The unique indexes remain
  // the race backstop if two submissions pass these checks at once.
  const existingShop = await prisma.shop.findUnique({
    where: { ownerId: user.id },
    select: { id: true },
  });
  if (existingShop) {
    return { ok: false, message: ALREADY_HAS_SHOP_MESSAGE };
  }

  const slugHolder = await prisma.shop.findUnique({
    where: { slug: input.slug },
    select: { id: true },
  });
  if (slugHolder) {
    return { ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } };
  }

  try {
    // One transaction holds both writes: a shop whose owner is still a `BUYER` would leave every
    // `/seller/**` surface unreachable, so the row and the role change commit together or not at
    // all. The Connect columns and capability flags are left to their schema defaults, because a
    // new shop cannot take payment until Stripe reports `charges_enabled`.
    await prisma.$transaction(async (tx) => {
      await tx.shop.create({
        data: {
          ownerId: user.id,
          name: input.name,
          slug: input.slug,
          about: input.about ?? null,
          locationCity: input.locationCity,
          locationRegion: input.locationRegion,
          locationCountry: input.locationCountry,
          // `uploadedAssetSchema` also carries `width`, `height`, `bytes` and `format` for the
          // upload cap checks; `Shop` has columns for none of them, so only the identifiers the
          // storefront renders are persisted.
          bannerPublicId: input.banner?.publicId ?? null,
          bannerUrl: input.banner?.url ?? null,
          logoPublicId: input.logo?.publicId ?? null,
          logoUrl: input.logo?.url ?? null,
        },
        select: { id: true },
      });

      // The `role: 'BUYER'` predicate is deliberate: any signed-in account can reach this route,
      // and an `ADMIN` who opens a shop must not be demoted to `SELLER`. A zero count for a
      // caller already `SELLER` or `ADMIN` is a no-op, not a failure.
      await tx.user.updateMany({
        where: { id: user.id, role: 'BUYER' },
        data: { role: 'SELLER' },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      // The losing side of a race, mapped exactly like the pre-checks: a held slug is the field
      // error the seller fixes, anything else is this account already owning a shop.
      return uniqueTargetText(error).includes('slug')
        ? { ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } }
        : { ok: false, message: ALREADY_HAS_SHOP_MESSAGE };
    }

    // Anything else propagates so the Server Action can log it and the route error boundary can
    // report it, rather than the form showing a cause this module cannot know.
    throw error;
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Updating storefront settings
// ---------------------------------------------------------------------------

/**
 * Saves the storefront settings — identity, about text, location and branding — of the shop the
 * signed-in caller owns.
 */
export async function updateShopSettings(
  input: UpdateShopSettingsInput,
  user: AuthUser,
): Promise<ShopWriteResult> {
  // The collision check excludes the caller's own row: a seller saving its settings without
  // changing the slug must not collide with itself.
  const slugHolder = await prisma.shop.findFirst({
    where: { slug: input.slug, NOT: { ownerId: user.id } },
    select: { id: true },
  });
  if (slugHolder) {
    return { ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } };
  }

  try {
    // `ownerId` sits inside the `where` clause, so ownership is decided by the database rather
    // than by a read followed by a comparison in JavaScript, and a caller who owns no shop
    // updates no row.
    const { count } = await prisma.shop.updateMany({
      where: { ownerId: user.id },
      data: {
        name: input.name,
        slug: input.slug,
        // Not a patch: the settings schema requires the core fields and its optional ones mean
        // the new value, so an absent `about`, `banner` or `logo` clears the column. A seller
        // removing its banner therefore clears `bannerPublicId` and `bannerUrl` together.
        about: input.about ?? null,
        locationCity: input.locationCity,
        locationRegion: input.locationRegion,
        locationCountry: input.locationCountry,
        bannerPublicId: input.banner?.publicId ?? null,
        bannerUrl: input.banner?.url ?? null,
        logoPublicId: input.logo?.publicId ?? null,
        logoUrl: input.logo?.url ?? null,
      },
    });

    if (count === 0) {
      return { ok: false, message: SHOP_NOT_FOUND_MESSAGE };
    }
  } catch (error) {
    // `Shop.slug` is the only unique key this update touches: the `ownerId` predicate already
    // pins the single row the caller owns, and the Connect columns are not written here.
    if (isUniqueViolation(error) && uniqueTargetText(error).includes('slug')) {
      return { ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } };
    }

    throw error;
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Shipping rates
// ---------------------------------------------------------------------------

/**
 * Creates one of the shop's shipping rates, or updates one the shop already owns when the input
 * carries an `id`.
 *
 * `shopId` is the caller's own shop id from the session guard and is never a value read from the
 * request. A shop may hold at most {@link MAX_SHIPPING_RATES_PER_SHOP} rates, archived ones
 * included; the ceiling is checked on the create branch only, because editing a rate the shop
 * already owns adds no row.
 */
export async function upsertShippingRate(
  input: ShippingRateInput,
  shopId: string,
): Promise<ShopWriteResult> {
  const rateId = input.id;

  if (rateId !== undefined) {
    // `shopId` in the `where` is what keeps another seller's rate out of reach: a foreign id and
    // an id that does not exist both match no row and read as the same refusal, so the form
    // never reveals which rates another shop offers.
    const { count } = await prisma.shippingRate.updateMany({
      where: { id: rateId, shopId },
      data: {
        name: input.name,
        speed: input.speed,
        priceCents: input.priceCents,
        minDays: input.minDays,
        maxDays: input.maxDays,
      },
    });

    // `shopId` and `isActive` are deliberately left out of the update: a rate's shop never
    // changes, and editing an archived rate must not put it back on offer. Editing a rate a
    // published product uses is allowed, because completed orders carry their own shipping
    // snapshot on `ShopOrder` rather than reading the rate back.
    if (count === 0) {
      return { ok: false, message: SHIPPING_RATE_NOT_FOUND_MESSAGE };
    }

    return { ok: true };
  }

  // The ceiling is a pre-check like the unique pre-checks in `createShop`, but no unique index
  // backstops it: `ShippingRate` has no per-shop key to collide on, so two submissions that pass
  // this count together can both insert and carry the shop past the ceiling. Archived rates are
  // counted too, because `listShippingRates` lists them and the settings page renders that whole
  // list.
  const existingRates = await prisma.shippingRate.count({ where: { shopId } });
  if (existingRates >= MAX_SHIPPING_RATES_PER_SHOP) {
    return { ok: false, message: SHIPPING_RATE_LIMIT_MESSAGE };
  }

  // A new rate is active from creation, which is what makes it selectable on a product. The
  // window `minDays <= maxDays` was already enforced by the schema's refinement.
  await prisma.shippingRate.create({
    data: {
      shopId,
      name: input.name,
      speed: input.speed,
      priceCents: input.priceCents,
      minDays: input.minDays,
      maxDays: input.maxDays,
      isActive: true,
    },
    select: { id: true },
  });

  return { ok: true };
}

/**
 * Archives one of the shop's shipping rates by clearing `isActive`, refusing while a published
 * product still offers it.
 *
 * A product may publish only with at least one assigned active rate, so retiring a rate an
 * `ACTIVE` listing depends on would leave that listing with no option a buyer can choose. A link
 * from a `DRAFT` or `ARCHIVED` product does not block the archive: that listing can drop the
 * rate before it publishes again.
 */
export async function archiveShippingRate(
  rateId: string,
  shopId: string,
): Promise<ShopWriteResult> {
  // `shopId` in the predicate is the ownership check, so another shop's rate resolves to `null`,
  // indistinguishable from an id that does not exist.
  const rate = await prisma.shippingRate.findFirst({
    where: { id: rateId, shopId },
    select: { id: true, isActive: true },
  });
  if (rate === null) {
    return { ok: false, message: SHIPPING_RATE_NOT_FOUND_MESSAGE };
  }

  // The one cross-domain read in this folder, and deliberate: `ProductShippingRate` belongs to
  // the products domain, but `src/server/products/service.ts` already imports the shops domain,
  // so calling into it from here would close an import cycle — and the refusal has to be decided
  // before any write, which no products-level function is shaped to answer. A bare `count` on the
  // link table is the smallest read that settles it, and this module writes nothing there.
  const activeUses = await prisma.productShippingRate.count({
    where: { shippingRateId: rateId, product: { status: 'ACTIVE' } },
  });
  if (activeUses > 0) {
    return { ok: false, message: SHIPPING_RATE_IN_USE_MESSAGE };
  }

  // Soft archive, never a delete: `ShopOrder` shipping snapshots and the seller's order and
  // payout history refer to the rate. The write repeats the ownership predicate, and a rate that
  // is already archived is rewritten to the same value, so a double-clicked form is harmless.
  const { count } = await prisma.shippingRate.updateMany({
    where: { id: rateId, shopId },
    data: { isActive: false },
  });
  if (count === 0) {
    return { ok: false, message: SHIPPING_RATE_NOT_FOUND_MESSAGE };
  }

  return { ok: true };
}
