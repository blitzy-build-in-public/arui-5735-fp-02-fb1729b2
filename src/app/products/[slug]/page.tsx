/**
 * Public product detail page for /products/[slug]: the gallery, the buy panel, the shop's shipping
 * options, the description and the paged review list.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { ReactElement } from 'react';

import { AddToCartForm } from '@/components/product/add-to-cart-form';
import { ProductGallery } from '@/components/product/product-gallery';
import { ReviewList } from '@/components/product/review-list';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { StarRating } from '@/components/ui/star-rating';
import { SHIPPING_SPEED_LABELS } from '@/lib/constants';
import { formatCents } from '@/lib/money';
import { getCurrentUser } from '@/server/auth/session';
import { addToCartAction } from '@/server/cart/actions';
import { getProductBySlug } from '@/server/products/queries';
import { listProductReviews } from '@/server/reviews/queries';
import { toggleWishlistAction } from '@/server/wishlist/actions';
import { isProductSaved } from '@/server/wishlist/queries';

import { WishlistToggle } from './wishlist-toggle';

// A listing's price, stock and reviews change whenever a seller edits it or a buyer reviews it, so
// the page renders per request rather than being prerendered at build time.
export const dynamic = 'force-dynamic';

/** Props of the product detail page: the slug of the listing and the review page query. */
export type ProductPageProps = {
  params: { slug: string };
  searchParams?: { page?: string | string[] };
};

// `generateMetadata` and the page component resolve the same product within one request, and a
// slug that matches no listing must not cost two failed lookups. React's cache memoises the read
// for the lifetime of that render only; it is not a cross-request data cache.
const getProductForPage = cache(getProductBySlug);

/** The muted line shown when a listing offers no active shipping rate. */
const NO_SHIPPING_MESSAGE = 'This seller has not listed shipping options yet.';

/**
 * Resolves the requested review page to a whole number of at least 1: a missing, repeated,
 * non-numeric, fractional or below-one value all mean page 1, so no invalid value reaches the
 * review query's `skip`.
 */
function parsePage(searchParams: ProductPageProps['searchParams']): number {
  const raw = searchParams?.page;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) {
    return 1;
  }

  const page = Number(value);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/** Builds the page title and description from the listing itself; a missing listing gets a title. */
export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  const product = await getProductForPage(params.slug);
  return product
    ? { title: product.title, description: product.description.slice(0, 160) }
    : { title: 'Product not found' };
}

/**
 * Renders the product detail page: photos beside the buy panel, then shipping options, the plain
 * text description and the paged reviews.
 *
 * The viewer is resolved for display only — a signed-in buyer sees its own saved state, a guest
 * sees `false` — and nothing on this page calls an authorization guard: a draft or archived
 * listing already resolves to `null` inside `getProductBySlug`'s `status: ACTIVE` filter and ends
 * at `notFound()`. No amount is computed here: every price is a persisted cent value rendered
 * through `formatCents`.
 */
export default async function ProductPage({
  params,
  searchParams,
}: ProductPageProps): Promise<ReactElement> {
  const product = await getProductForPage(params.slug);
  if (product === null) {
    notFound();
  }

  const page = parsePage(searchParams);
  const [reviews, user] = await Promise.all([
    listProductReviews(product.id, { page }),
    getCurrentUser(),
  ]);

  const saved = user !== null ? await isProductSaved(user.id, product.id) : false;
  const inStock = product.variants.some((variant) => variant.stock > 0);
  // The variant the buy panel starts on: the first one still in stock, else the first listed, so
  // a sold-out selection is never preferred over a purchasable one.
  const defaultVariantId =
    product.variants.find((variant) => variant.stock > 0)?.id ?? product.variants[0]?.id;

  // Canonical slug from the persisted row, so a paged review URL never carries an aliased slug.
  const buildHref = (targetPage: number): string => `/products/${product.slug}?page=${targetPage}`;

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <ProductGallery images={product.images} title={product.title} />

        <Card>
          <CardBody className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold text-text">{product.title}</h1>
              <Link
                href={`/shops/${product.shop.slug}`}
                className="self-start rounded text-sm text-brand-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                {product.shop.name}
              </Link>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {product.ratingCount > 0 ? (
                <StarRating value={product.averageRating ?? 0} count={product.ratingCount} />
              ) : (
                <p className="text-sm text-text-muted">No reviews yet</p>
              )}
              <Badge tone={inStock ? 'success' : 'danger'}>{inStock ? 'In stock' : 'Sold out'}</Badge>
            </div>

            <p className="text-xl font-semibold text-text">{formatCents(product.priceCents)}</p>

            {/* Each control is keyed by the listing, so a client-side move to another product —
                which keeps the route segment mounted — resets its selection and saved state. */}
            <AddToCartForm
              key={`add-to-cart-${product.id}`}
              variants={product.variants.map((variant) => ({
                id: variant.id,
                label: variant.label,
                priceCents: variant.priceCents,
                stock: variant.stock,
              }))}
              defaultVariantId={defaultVariantId}
              addToCartAction={addToCartAction}
            />

            <WishlistToggle
              key={`wishlist-toggle-${product.id}`}
              productId={product.id}
              initialSaved={saved}
              isAuthenticated={user !== null}
              toggleWishlistAction={toggleWishlistAction}
            />
          </CardBody>
        </Card>
      </div>

      <section aria-labelledby="shipping-heading" className="mt-8">
        <h2 id="shipping-heading" className="mb-4 text-xl font-semibold text-text">
          Shipping options
        </h2>
        {product.shippingRates.length > 0 ? (
          // `role="list"` restores the list semantics Tailwind's preflight strips from a `ul`.
          <ul role="list" className="flex flex-col gap-2">
            {product.shippingRates.map((rate) => (
              <li
                key={rate.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-4 py-3"
              >
                <span className="font-medium text-text">{rate.name}</span>
                <span className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
                  <span>{SHIPPING_SPEED_LABELS[rate.speed] ?? rate.speed}</span>
                  <span>{`${rate.minDays}–${rate.maxDays} days`}</span>
                </span>
                <span className="font-medium text-text">{formatCents(rate.priceCents)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-text-muted">{NO_SHIPPING_MESSAGE}</p>
        )}
      </section>

      <section aria-labelledby="description-heading" className="mt-8">
        <h2 id="description-heading" className="mb-4 text-xl font-semibold text-text">
          Description
        </h2>
        {/* Plain text with its line breaks preserved — seller input is never rendered as HTML. */}
        <p className="whitespace-pre-line text-text">{product.description}</p>
      </section>

      <section aria-labelledby="reviews-heading" className="mt-8">
        <h2 id="reviews-heading" className="mb-4 text-xl font-semibold text-text">
          Reviews
        </h2>
        {/* `ReviewList` renders its own empty state, so the section needs no second one. */}
        <ReviewList reviews={reviews.items} />
        <Pagination
          page={reviews.page}
          pageCount={reviews.pageCount}
          buildHref={buildHref}
          className="mt-6"
        />
      </section>
    </main>
  );
}
