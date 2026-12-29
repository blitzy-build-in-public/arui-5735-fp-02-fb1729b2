import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PublicShop, PublicShopProduct } from '@/server/shops/queries';

// The storefront is a Server Component whose one read is the shops domain's `getShopBySlug`.
// Stubbing that function keeps Prisma, the database and a request scope out of this suite, and
// lets each case decide the shop the page receives — including no shop at all.
const shopReads = vi.hoisted(() => ({
  getShopBySlug: vi.fn<(slug: string) => Promise<PublicShop | null>>(),
}));

vi.mock('@/server/shops/queries', () => ({ getShopBySlug: shopReads.getShopBySlug }));

// Next's own `notFound()` throws a framework-internal error that only the App Router's renderer
// understands, which is what stops the page from rendering a shop that does not exist. The stub
// throws a marker error of its own so the page's control flow — stop rendering and propagate — is
// preserved, and records the call so the case can assert the page reached it.
const navigation = vi.hoisted(() => ({
  notFound: vi.fn<() => never>(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('next/navigation', () => ({ notFound: navigation.notFound }));

// React 18 ships `cache` only in the server build Next's bundler resolves for Server Components,
// while the test runner resolves the default `react` entry, which has no `cache`: importing the
// page would throw before any case runs. The stand-in returns the function unchanged, so the
// page's read still runs once per call and each case can assert the slug it was given.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();

  return {
    ...actual,
    cache: <T,>(fn: T): T => fn,
  };
});

import ShopPage, { generateMetadata } from '@/app/shops/[slug]/page';

/** One published product as the storefront query returns it: priced, rated, pictured and stocked. */
const PRODUCTS: PublicShopProduct[] = [
  {
    id: 'prod-speckled-mug',
    slug: 'speckled-stoneware-mug',
    title: 'Speckled Stoneware Mug',
    priceCents: 4200,
    currency: 'USD',
    averageRating: 4.8,
    ratingCount: 5,
    publishedAt: new Date('2025-03-02T15:00:00.000Z'),
    imageUrl: '/seed/product-mug.svg',
    imageAlt: 'A speckled stoneware mug on a wooden table',
    inStock: true,
  },
  {
    id: 'prod-serving-bowl',
    slug: 'ash-glazed-serving-bowl',
    title: 'Ash-Glazed Serving Bowl',
    priceCents: 7800,
    currency: 'USD',
    averageRating: null,
    ratingCount: 0,
    publishedAt: new Date('2025-02-18T09:30:00.000Z'),
    imageUrl: null,
    imageAlt: null,
    inStock: false,
  },
];

/** The shop record `getShopBySlug` resolves, with the two products above on its storefront. */
const SHOP: PublicShop = {
  id: 'shop-clay-and-kiln',
  name: 'Clay & Kiln',
  slug: 'clay-and-kiln',
  about: 'Small-batch stoneware thrown in Asheville.',
  bannerUrl: '/seed/shop-banner-01.svg',
  logoUrl: '/seed/shop-logo-01.svg',
  locationCity: 'Asheville',
  locationRegion: 'NC',
  locationCountry: 'USA',
  createdAt: new Date('2024-11-01T12:00:00.000Z'),
  averageRating: 4.8,
  ratingCount: 5,
  products: PRODUCTS,
};

/** A slug that matches no shop, so the read returns null and the page must answer 404. */
const MISSING_SLUG = 'no-such-shop';

/** The markup a render produced, parsed into the document a browser receives. */
type RenderedPage = { html: string; document: Document };

/** Runs the page for one slug and parses its static markup into a document. */
async function renderShopPage(slug: string): Promise<RenderedPage> {
  const html = renderToStaticMarkup(await ShopPage({ params: { slug } }));

  return { html, document: new DOMParser().parseFromString(html, 'text/html') };
}

/** The one element a selector matches, failing loudly when it matches none or several. */
function requireOne<T extends Element>(root: ParentNode, selector: string): T {
  const matches = Array.from(root.querySelectorAll<T>(selector));
  const [first] = matches;

  if (first === undefined || matches.length !== 1) {
    throw new Error(`Expected exactly one ${selector}, found ${matches.length}`);
  }

  return first;
}

/**
 * The public storefront route renders its own `<main>` landmark: the root layout deliberately
 * renders none, so the page's is the only one a visitor's assistive technology finds. These cases
 * hold that landmark and what it contains — the shop's branding panel, its products section and
 * the empty state — against the rendered document.
 */
describe('ShopPage', () => {
  beforeEach(() => {
    shopReads.getShopBySlug.mockReset();
    navigation.notFound.mockClear();
  });

  it('renders one main landmark holding the shop branding and one list item per product', async () => {
    shopReads.getShopBySlug.mockResolvedValue(SHOP);

    const { document } = await renderShopPage('clay-and-kiln');

    expect(document.querySelectorAll('main')).toHaveLength(1);

    const main = requireOne<HTMLElement>(document, 'main');

    // The branding panel: the shop name as the page's only level-one heading, with its location.
    const shopName = requireOne<HTMLHeadingElement>(main, 'h1');
    expect(shopName.textContent).toBe('Clay & Kiln');
    expect(main.textContent).toContain('Asheville, NC, USA');

    // The products section sits inside the same landmark, labelled by its own heading.
    const productsHeading = requireOne<HTMLHeadingElement>(main, 'h2#shop-products-heading');
    expect(productsHeading.textContent).toBe('Products');

    const productsSection = requireOne<HTMLElement>(
      main,
      'section[aria-labelledby="shop-products-heading"]',
    );
    expect(productsSection.contains(productsHeading)).toBe(true);

    const list = requireOne<HTMLUListElement>(productsSection, 'ul[role="list"]');
    const items = Array.from(list.querySelectorAll('li'));

    expect(items).toHaveLength(PRODUCTS.length);
    expect(items.map((item) => item.querySelector('h3')?.textContent)).toEqual(
      PRODUCTS.map((product) => product.title),
    );
    expect(items.map((item) => item.querySelector('a')?.getAttribute('href'))).toEqual(
      PRODUCTS.map((product) => `/products/${product.slug}`),
    );
    expect(productsSection.textContent).not.toContain('No products yet');
  });

  it('renders the empty state inside the main landmark when the shop has published nothing', async () => {
    shopReads.getShopBySlug.mockResolvedValue({
      ...SHOP,
      averageRating: null,
      ratingCount: 0,
      products: [],
    });

    const { html, document } = await renderShopPage('clay-and-kiln');

    expect(document.querySelectorAll('main')).toHaveLength(1);

    const main = requireOne<HTMLElement>(document, 'main');
    const productsSection = requireOne<HTMLElement>(
      main,
      'section[aria-labelledby="shop-products-heading"]',
    );

    expect(productsSection.querySelector('ul')).toBeNull();
    expect(productsSection.textContent).toContain('No products yet');
    expect(productsSection.textContent).toContain(
      'Clay & Kiln has not published any products yet.',
    );
    expect(html).not.toContain('<ul');
  });

  it('calls notFound and renders nothing for an unknown slug', async () => {
    shopReads.getShopBySlug.mockResolvedValue(null);

    await expect(ShopPage({ params: { slug: MISSING_SLUG } })).rejects.toThrow('NEXT_NOT_FOUND');

    expect(shopReads.getShopBySlug).toHaveBeenCalledWith(MISSING_SLUG);
    expect(navigation.notFound).toHaveBeenCalledTimes(1);
    expect(navigation.notFound).toHaveBeenCalledWith();
  });
});

/**
 * Next calls `generateMetadata` separately from the page component for the same request; it reads
 * the shop through the same memoised query, so the title comes from the shop's own branding.
 */
describe('generateMetadata', () => {
  beforeEach(() => {
    shopReads.getShopBySlug.mockReset();
  });

  it('titles the page with the shop name and describes it with its about text', async () => {
    shopReads.getShopBySlug.mockResolvedValue(SHOP);

    await expect(generateMetadata({ params: { slug: 'clay-and-kiln' } })).resolves.toEqual({
      title: 'Clay & Kiln',
      description: 'Small-batch stoneware thrown in Asheville.',
    });
    expect(shopReads.getShopBySlug).toHaveBeenCalledWith('clay-and-kiln');
  });
});
