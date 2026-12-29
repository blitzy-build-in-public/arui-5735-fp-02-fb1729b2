import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SHIPPING_SPEED_OPTIONS } from '@/lib/constants';
import { SEARCH_SORTS, type SearchParams } from '@/lib/validations/search';

// The panel's only side effect is a client-side navigation: submitting the form asks the App
// Router for the next /search URL and the server re-queries from it. Replacing the router hook
// records that URL without mounting a router, while the panel itself stays real — the form, the
// ui primitives and the search-params contract are what these cases prove.
const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn<(url: string) => void>() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/search',
  useSearchParams: () => new URLSearchParams(),
}));

import { FilterPanel, type FilterPanelProps } from '@/components/search/filter-panel';

/** The categories the panel offers: each option's value is the slug the search query filters by. */
const CATEGORIES: FilterPanelProps['categories'] = [
  { id: 'cat-ceramics', name: 'Ceramics', slug: 'ceramics' },
  { id: 'cat-textiles', name: 'Textiles', slug: 'textiles' },
];

/** The params of a first visit to /search, where no filter is set. */
const NO_FILTERS: SearchParams = { sort: 'newest', page: 1 };

/** Label of every control the panel must expose, in the order it renders them. */
const CONTROL_LABELS = [
  'Category',
  'Minimum price',
  'Maximum price',
  'Minimum rating',
  'Shipping speed',
  'Location',
];

const APPLY_BUTTON = /apply filters/i;

/** Renders the panel with the fixture categories and the params under test. */
function renderPanel(params: SearchParams): void {
  render(<FilterPanel categories={CATEGORIES} params={params} />);
}

/**
 * The one URL the panel pushed on submit, with its query parsed. Fails rather than returning a
 * partial read so every submitting case records that exactly one navigation happened.
 */
function pushedUrl(): { href: string; query: URLSearchParams } {
  expect(pushMock).toHaveBeenCalledTimes(1);
  const href = pushMock.mock.calls[0]?.[0];
  if (typeof href !== 'string') {
    throw new Error('router.push did not receive a URL string');
  }
  return { href, query: new URLSearchParams(href.split('?')[1] ?? '') };
}

/** A select's options as `{ value, label }` pairs in render order. */
function optionEntries(select: HTMLElement): { value: string; label: string }[] {
  return within(select)
    .getAllByRole('option')
    .map((option) => ({
      value: option.getAttribute('value') ?? '',
      label: option.textContent?.trim() ?? '',
    }));
}

/** The form's hidden inputs as `{ name, value }` pairs in render order. */
function hiddenInputs(form: HTMLElement): { name: string; value: string }[] {
  return Array.from(form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')).map((input) => ({
    name: input.name,
    value: input.value,
  }));
}

/** Hidden-field cases: the native GET submit carries the term and a non-default sort along. */
const HIDDEN_INPUT_CASES: {
  description: string;
  params: SearchParams;
  hidden: { name: string; value: string }[];
}[] = [
  {
    description: 'carries the term and a non-default sort',
    params: { q: 'mug', sort: 'price_asc', page: 1 },
    hidden: [
      { name: 'q', value: 'mug' },
      { name: 'sort', value: 'price_asc' },
    ],
  },
  {
    description: 'carries the term only while the sort stays the newest default',
    params: { q: 'mug', sort: 'newest', page: 1 },
    hidden: [{ name: 'q', value: 'mug' }],
  },
  {
    description: 'carries neither on a first visit with no filters',
    params: NO_FILTERS,
    hidden: [],
  },
];

/** Reset-link cases: the current term is kept however the other params stand. */
const RESET_CASES: { description: string; params: SearchParams; href: string }[] = [
  {
    description: 'keeps the current term',
    params: { q: 'mug', sort: 'newest', page: 1 },
    href: '/search?q=mug',
  },
  {
    description: 'drops every filter, the sort and the page',
    params: { q: 'mug', category: 'ceramics', minRating: 4, sort: 'price_asc', page: 3 },
    href: '/search?q=mug',
  },
  {
    description: 'encodes a term that contains a space',
    params: { q: 'glazed mug', sort: 'newest', page: 1 },
    href: '/search?q=glazed+mug',
  },
  {
    description: 'points at bare /search when no term is set',
    params: NO_FILTERS,
    href: '/search',
  },
];

describe('FilterPanel', () => {
  beforeEach(() => {
    pushMock.mockClear();
  });

  it('exposes all six filters by label inside the filter form', () => {
    renderPanel(NO_FILTERS);

    const form = screen.getByRole('form', { name: 'Filter search results' });

    for (const label of CONTROL_LABELS) {
      expect(within(form).getByLabelText(label)).toBeInTheDocument();
    }
    expect(within(form).getByRole('button', { name: APPLY_BUTTON })).toBeInTheDocument();
  });

  it('submits as a native GET form to /search so the filters also apply without JavaScript', () => {
    renderPanel(NO_FILTERS);

    const form = screen.getByRole('form', { name: 'Filter search results' });

    expect(form).toHaveAttribute('action', '/search');
    expect(form).toHaveAttribute('method', 'get');
  });

  it.each(HIDDEN_INPUT_CASES)(
    'keeps the term and sort context for the native submit: $description',
    ({ params, hidden }) => {
      renderPanel(params);

      const form = screen.getByRole('form', { name: 'Filter search results' });

      expect(hiddenInputs(form)).toEqual(hidden);
    },
  );

  it('starts every control unset, with an Any option in the category, rating and speed selects', () => {
    renderPanel(NO_FILTERS);

    const category = screen.getByLabelText('Category');
    const minPrice = screen.getByLabelText('Minimum price');
    const maxPrice = screen.getByLabelText('Maximum price');
    const minRating = screen.getByLabelText('Minimum rating');
    const shippingSpeed = screen.getByLabelText('Shipping speed');
    const location = screen.getByLabelText('Location');

    // jest-dom reports a number input as `null` when blank and as a number when filled, so the
    // price bounds are held to that reading while the selects and the text field read `''`.
    for (const control of [minPrice, maxPrice]) {
      expect(control).toHaveValue(null);
    }
    for (const control of [category, minRating, shippingSpeed, location]) {
      expect(control).toHaveValue('');
    }

    expect(optionEntries(category)).toEqual([
      { value: '', label: 'Any' },
      { value: 'ceramics', label: 'Ceramics' },
      { value: 'textiles', label: 'Textiles' },
    ]);
    expect(optionEntries(minRating)).toEqual([
      { value: '', label: 'Any' },
      { value: '1', label: '1 star' },
      { value: '2', label: '2 stars' },
      { value: '3', label: '3 stars' },
      { value: '4', label: '4 stars' },
      { value: '5', label: '5 stars' },
    ]);
    expect(optionEntries(shippingSpeed)).toEqual([
      { value: '', label: 'Any' },
      ...SHIPPING_SPEED_OPTIONS.map(({ value, label }) => ({ value, label })),
    ]);
  });

  it('submits the chosen category by slug and leaves the unset filters out of the URL', async () => {
    const user = userEvent.setup();
    renderPanel(NO_FILTERS);

    await user.selectOptions(screen.getByLabelText('Category'), 'ceramics');
    expect(screen.getByLabelText('Category')).toHaveValue('ceramics');

    await user.click(screen.getByRole('button', { name: APPLY_BUTTON }));

    const { href, query } = pushedUrl();

    expect(href.startsWith('/search?')).toBe(true);
    expect(query.get('category')).toBe('ceramics');
    expect(query.get('sort')).toBe('newest');
    for (const key of ['minPrice', 'maxPrice', 'minRating', 'shippingSpeed', 'location', 'page']) {
      expect(query.has(key)).toBe(false);
    }
  });

  it('submits every filter the visitor sets, trimming the location text', async () => {
    const user = userEvent.setup();
    renderPanel(NO_FILTERS);

    await user.selectOptions(screen.getByLabelText('Category'), 'ceramics');
    await user.type(screen.getByLabelText('Minimum price'), '10');
    await user.type(screen.getByLabelText('Maximum price'), '25');
    await user.selectOptions(screen.getByLabelText('Minimum rating'), '4');
    await user.selectOptions(screen.getByLabelText('Shipping speed'), 'EXPRESS');
    await user.type(screen.getByLabelText('Location'), '  Asheville  ');

    await user.click(screen.getByRole('button', { name: APPLY_BUTTON }));

    const { query } = pushedUrl();

    expect(Object.fromEntries(query)).toEqual({
      category: 'ceramics',
      minPrice: '10',
      maxPrice: '25',
      minRating: '4',
      shippingSpeed: 'EXPRESS',
      location: 'Asheville',
      sort: 'newest',
    });
  });

  it.each(SEARCH_SORTS)('keeps the term and the %s sort while applying a new category', async (sort) => {
    const user = userEvent.setup();
    renderPanel({ q: 'mug', sort, page: 2 });

    await user.selectOptions(screen.getByLabelText('Category'), 'textiles');
    expect(screen.getByLabelText('Category')).toHaveValue('textiles');
    await user.click(screen.getByRole('button', { name: APPLY_BUTTON }));

    const { query } = pushedUrl();

    expect(query.get('q')).toBe('mug');
    expect(query.get('sort')).toBe(sort);
    expect(query.get('category')).toBe('textiles');
    expect(query.has('page')).toBe(false);
    // The hidden fields the native submit needs must not leak into the URL the handler pushes.
    expect(Object.fromEntries(query)).toEqual({ category: 'textiles', q: 'mug', sort });
  });

  it('populates every control from the params it is given', () => {
    renderPanel({
      q: 'mug',
      sort: 'newest',
      page: 1,
      category: 'ceramics',
      minPriceCents: 1000,
      maxPriceCents: 2500,
      minRating: 4,
      shippingSpeed: 'EXPRESS',
      location: 'Asheville',
    });

    expect(screen.getByLabelText('Category')).toHaveValue('ceramics');
    expect(screen.getByLabelText('Minimum price')).toHaveValue(10);
    expect(screen.getByLabelText('Maximum price')).toHaveValue(25);
    expect(screen.getByLabelText('Minimum rating')).toHaveValue('4');
    expect(screen.getByLabelText('Shipping speed')).toHaveValue('EXPRESS');
    expect(screen.getByLabelText('Location')).toHaveValue('Asheville');
  });

  it.each([1, 2])('reflects an applied minimum rating of %i stars in its select', (minRating) => {
    renderPanel({ sort: 'newest', page: 1, minRating });

    expect(screen.getByLabelText('Minimum rating')).toHaveValue(String(minRating));
  });

  it.each(RESET_CASES)('links reset to /search so it $description', ({ params, href }) => {
    renderPanel(params);

    const reset = screen.getByRole('link', { name: /reset/i });

    expect(reset).toHaveAttribute('href', href);
    expect(screen.queryByRole('button', { name: /reset/i })).not.toBeInTheDocument();
  });
});
