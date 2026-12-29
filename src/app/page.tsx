/**
 * Home page: the hero search, the seeded category index and the twelve newest active listings.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';

import { ProductCard } from '@/components/product/product-card';
import { SearchBar } from '@/components/search/search-bar';
import { Button } from '@/components/ui/button';
import { Card, CardBody } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { listHomeCategories, listRecentProducts } from '@/server/products/queries';

// Categories and listings come from the database and change whenever a seller publishes, so the
// page renders per request rather than being prerendered at build time.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Home',
  description:
    'Browse one-of-a-kind crafts from independent makers, search by category and check out securely with Stripe.',
};

/**
 * The marketplace home page: a dynamic Server Component that reads the category list and the most
 * recently published active products, then hands each row to a presentational primitive. No amount
 * is computed here — `ProductCard` renders each price with `formatCents` from the persisted cents.
 */
export default async function HomePage(): Promise<ReactElement> {
  const [categories, products] = await Promise.all([listHomeCategories(), listRecentProducts()]);

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-12 px-4 py-8 sm:py-12">
      <section aria-labelledby="home-hero-heading">
        <Card>
          <CardBody className="flex flex-col gap-5 p-6 sm:p-8">
            <div className="flex flex-col gap-2">
              <h1 id="home-hero-heading" className="text-2xl font-semibold text-text">
                Handmade Marketplace
              </h1>
              <p className="max-w-2xl text-text-muted">
                One-of-a-kind crafts from independent makers — search the catalogue, browse a
                category below, and check out once through Stripe.
              </p>
            </div>
            {/* A native GET form, so search works in the URL and without JavaScript. */}
            <SearchBar
              id="home-search"
              ariaLabel="Search the marketplace"
              className="max-w-xl"
            />
          </CardBody>
        </Card>
      </section>

      {/* Skipped entirely when the taxonomy is empty: an empty grid earns no heading. */}
      {categories.length > 0 ? (
        <section aria-labelledby="home-categories-heading" className="flex flex-col gap-4">
          <h2 id="home-categories-heading" className="text-xl font-semibold text-text">
            Shop by category
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {categories.map((category) => (
              <Card key={category.id} as="article" className="h-full">
                <Link
                  href={`/search?category=${encodeURIComponent(category.slug)}`}
                  className="block h-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  <CardBody className="flex h-full flex-col gap-1">
                    <span className="text-base font-medium text-text">{category.name}</span>
                    {category.description ? (
                      <p className="text-sm text-text-muted">{category.description}</p>
                    ) : null}
                  </CardBody>
                </Link>
              </Card>
            ))}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="home-products-heading" className="flex flex-col gap-4">
        <h2 id="home-products-heading" className="text-xl font-semibold text-text">
          Newest products
        </h2>
        {products.length > 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {products.map((product) => (
              <ProductCard
                key={product.id}
                product={{
                  id: product.id,
                  slug: product.slug,
                  title: product.title,
                  priceCents: product.priceCents,
                  averageRating: product.averageRating,
                  ratingCount: product.ratingCount,
                  // The seller-authored alt text travels from the read with the photo; the card
                  // falls back to the product title only when the seller wrote none.
                  imageUrl: product.primaryImageUrl,
                  imageAlt: product.primaryImageAlt,
                  inStock: product.inStock,
                  shopName: product.shop.name,
                }}
              />
            ))}
          </div>
        ) : (
          <EmptyState
            title="No products yet"
            description="Sellers are still setting up their shops — check back soon."
            action={
              <Button asChild>
                <Link href="/seller/onboarding">Start selling</Link>
              </Button>
            }
          />
        )}
      </section>

      <section aria-labelledby="home-seller-heading">
        <Card>
          <CardBody className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <h2 id="home-seller-heading" className="text-xl font-semibold text-text">
                Have something handmade to sell?
              </h2>
              <p className="text-text-muted">
                Open a storefront, list your products with photos and variants, and get paid through
                Stripe.
              </p>
            </div>
            <Button asChild className="shrink-0">
              <Link href="/seller/onboarding">Start selling</Link>
            </Button>
          </CardBody>
        </Card>
      </section>
    </main>
  );
}
