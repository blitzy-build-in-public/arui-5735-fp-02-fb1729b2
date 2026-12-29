/** Public storefront page for /shops/[slug]: shop identity, location, rating and its ACTIVE products. */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { ShopHeader } from '@/components/layout/shop-header';
import { ProductCard } from '@/components/product/product-card';
import { EmptyState } from '@/components/ui/empty-state';
import { getShopBySlug } from '@/server/shops/queries';

export const dynamic = 'force-dynamic';

export type ShopPageProps = {
  params: { slug: string };
};

// `generateMetadata` and the page component resolve the same shop within one request, and a slug
// that matches no shop must not cost two failed lookups. React's cache memoises the read for the
// lifetime of that render only; it is not a cross-request data cache, so nothing is shared between
// visitors.
const getShopForPage = cache(getShopBySlug);

/** Builds the page title and description from the shop's own branding. */
export async function generateMetadata({ params }: ShopPageProps): Promise<Metadata> {
  const shop = await getShopForPage(params.slug);
  return shop ? { title: shop.name, description: shop.about ?? undefined } : { title: 'Shop not found' };
}

/** Renders the public storefront: the shop's branding panel followed by its published products. */
export default async function ShopPage({ params }: ShopPageProps): Promise<JSX.Element> {
  const shop = await getShopForPage(params.slug);
  if (!shop) {
    notFound();
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-6">
      <ShopHeader
        shop={{
          name: shop.name,
          slug: shop.slug,
          bannerUrl: shop.bannerUrl ?? undefined,
          logoUrl: shop.logoUrl ?? undefined,
          about: shop.about ?? undefined,
          locationCity: shop.locationCity,
          locationRegion: shop.locationRegion,
          locationCountry: shop.locationCountry,
        }}
        rating={{ average: shop.averageRating, count: shop.ratingCount }}
      />

      <section aria-labelledby="shop-products-heading" className="mt-8">
        <h2 id="shop-products-heading" className="mb-4 text-xl font-semibold text-text">
          Products
        </h2>
        {shop.products.length > 0 ? (
          // `role="list"` restores the list semantics Tailwind's preflight strips from a `ul`.
          <ul role="list" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {shop.products.map((product) => (
              <li key={product.id}>
                <ProductCard
                  product={{
                    id: product.id,
                    slug: product.slug,
                    title: product.title,
                    priceCents: product.priceCents,
                    averageRating: product.averageRating,
                    ratingCount: product.ratingCount,
                    imageUrl: product.imageUrl,
                    imageAlt: product.imageAlt,
                    inStock: product.inStock,
                    shopName: shop.name,
                  }}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No products yet"
            description={`${shop.name} has not published any products yet.`}
          />
        )}
      </section>
    </main>
  );
}
