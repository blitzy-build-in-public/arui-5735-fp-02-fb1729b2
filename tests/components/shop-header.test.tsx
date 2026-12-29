import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ShopHeader, type ShopHeaderProps } from '@/components/layout/shop-header';

const BANNER_URL = '/seed/shop-banner-01.svg';
const LOGO_URL = '/seed/shop-logo-01.svg';
const LOCATION_LINE = 'Asheville, NC, USA';
const ABOUT_TEXT = 'Small-batch ceramics.\nFired in a wood kiln.\n<script>alert("x")</script>';

/** A shop carrying every optional field, including an about text that would run as HTML. */
const fullShop: ShopHeaderProps['shop'] = {
  name: 'Kiln & Clay',
  slug: 'kiln-and-clay',
  bannerUrl: BANNER_URL,
  logoUrl: LOGO_URL,
  about: ABOUT_TEXT,
  locationCity: 'Asheville',
  locationRegion: 'NC',
  locationCountry: 'USA',
};

/** The same shop with no banner, logo or about text, so every fallback path renders. */
const minimalShop: ShopHeaderProps['shop'] = {
  name: 'Kiln & Clay',
  slug: 'kiln-and-clay',
  locationCity: 'Asheville',
  locationRegion: 'NC',
  locationCountry: 'USA',
};

/** Rating shapes that must all fall through to the `No reviews yet` placeholder. */
const NO_RATING_CASES: { label: string; rating: ShopHeaderProps['rating'] }[] = [
  { label: 'no rating is supplied', rating: undefined },
  { label: 'the count is zero and the average is null', rating: { average: null, count: 0 } },
  { label: 'the count is zero but an average is set', rating: { average: 4.9, count: 0 } },
];

describe('ShopHeader', () => {
  it('runs under jsdom', () => {
    expect(typeof window).not.toBe('undefined');
    expect(typeof document).not.toBe('undefined');

    render(<ShopHeader shop={minimalShop} />);

    expect(screen.getByRole('heading', { level: 1, name: /Kiln & Clay/ })).toBeInTheDocument();
  });

  it('renders the shop name as the page\'s only level-one heading', () => {
    render(<ShopHeader shop={fullShop} rating={{ average: 4.5, count: 12 }} />);

    expect(screen.getByRole('heading', { level: 1, name: /Kiln & Clay/ })).toBeInTheDocument();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
  });

  it('renders the location as city, region and country', () => {
    render(<ShopHeader shop={fullShop} rating={{ average: 4.5, count: 12 }} />);

    expect(screen.getByText(LOCATION_LINE)).toBeInTheDocument();
  });

  it('exposes the rating summary through the star rating text alternative', () => {
    render(<ShopHeader shop={fullShop} rating={{ average: 4.5, count: 12 }} />);

    expect(screen.getByRole('img', { name: 'Rated 4.5 out of 5' })).toBeInTheDocument();
    expect(screen.getByText('(12)')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('12 reviews').closest('[aria-hidden="true"]')).toBeNull();
  });

  it('singularises the review count when the shop has one review', () => {
    render(<ShopHeader shop={fullShop} rating={{ average: 5, count: 1 }} />);

    expect(screen.getByRole('img', { name: 'Rated 5.0 out of 5' })).toBeInTheDocument();
    expect(screen.getByText('(1)')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('1 review').closest('[aria-hidden="true"]')).toBeNull();
  });

  it.each(NO_RATING_CASES)('shows "No reviews yet" when $label', ({ rating }) => {
    render(<ShopHeader shop={fullShop} rating={rating} />);

    expect(screen.getByText('No reviews yet')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /^Rated / })).not.toBeInTheDocument();
  });

  it('renders the about text as plain text, keeping its line breaks and never as HTML', () => {
    render(<ShopHeader shop={fullShop} />);

    const aboutEl = screen.getByText(/Small-batch ceramics/);

    expect(aboutEl.textContent).toContain('Small-batch ceramics.\nFired in a wood kiln.');
    expect(aboutEl).toHaveClass('whitespace-pre-line');
    expect(screen.getByText(/<script>/)).toBeInTheDocument();
    expect(screen.getByText(/alert\("x"\)/)).toBeInTheDocument();
    expect(aboutEl.querySelector('script')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
  });

  it('renders the banner and the logo when the shop has them', () => {
    render(<ShopHeader shop={fullShop} rating={{ average: 4.5, count: 12 }} />);

    const sources = Array.from(document.images).map((img) => img.getAttribute('src') ?? '');

    expect(sources.some((src) => src.includes(BANNER_URL))).toBe(true);
    expect(sources.some((src) => src.includes(LOGO_URL))).toBe(true);
  });

  it('marks the logo decorative so no image repeats the shop name beside the heading', () => {
    render(<ShopHeader shop={fullShop} rating={{ average: 4.5, count: 12 }} />);

    const logo = Array.from(document.images).find((img) =>
      (img.getAttribute('src') ?? '').includes(LOGO_URL),
    );

    expect(logo?.getAttribute('alt')).toBe('');
    expect(screen.queryByRole('img', { name: /Kiln & Clay/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: /Kiln & Clay/ })).toBeInTheDocument();
  });

  it('renders the identity panel when banner, logo, about and rating are all absent', () => {
    render(<ShopHeader shop={minimalShop} />);

    expect(screen.getByRole('heading', { level: 1, name: /Kiln & Clay/ })).toBeInTheDocument();
    expect(screen.getByText(LOCATION_LINE)).toBeInTheDocument();
    expect(screen.getByText('No reviews yet')).toBeInTheDocument();
    expect(document.images).toHaveLength(0);
    expect(screen.queryByText(/Small-batch ceramics/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'About' })).not.toBeInTheDocument();
  });

  it('renders no header landmark, leaving the site header as the page\'s only banner', () => {
    render(<ShopHeader shop={fullShop} rating={{ average: 4.5, count: 12 }} />);

    expect(document.querySelector('header')).toBeNull();
  });
});
