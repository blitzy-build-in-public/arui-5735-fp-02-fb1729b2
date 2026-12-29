// Vitest's globals are enabled in `vitest.config.ts`, but tsconfig.json declares
// no `vitest/globals` types, so an unimported `describe` fails `tsc --noEmit`.
// The explicit import keeps the suite type-checked, as every suite here does.
import { describe, expect, it } from 'vitest';

import { SHIPPING_SPEEDS, type ShippingSpeedValue } from '@/lib/constants';
import {
  MAX_SEARCH_PAGE,
  parseSearchParams,
  SEARCH_SORTS,
  searchParamsSchema,
  type SearchParams,
  type SearchSort,
} from '@/lib/validations/search';

/**
 * Query-string contract of the `/search` page.
 *
 * `parseSearchParams` is the boundary between an untrusted address bar and the
 * typed query `searchProducts` runs, so the cases below pin three properties:
 * only the nine known query keys are read, every malformed value degrades to
 * absent or the default instead of throwing, and the decimal price bounds are
 * converted once to integer cents. The schema's own strict refusal of an
 * unknown key is asserted alongside, because that is what keeps a card-shaped
 * key out of the search boundary even for a caller that parses a raw object.
 */

/** A Next.js `searchParams` object as the `/search` page receives it. */
type RawSearchParams = Record<string, string | string[] | undefined>;

/**
 * Reads a shipping speed by rank without an unchecked index access, failing
 * loudly when `SHIPPING_SPEEDS` is shorter than the assertion expects.
 */
function speedAt(index: number): ShippingSpeedValue {
  const speed = SHIPPING_SPEEDS[index];
  if (speed === undefined) {
    throw new Error(`SHIPPING_SPEEDS has no entry at index ${index}`);
  }
  return speed;
}

/** The nine query keys of the search page, as the URL carries them. */
const KNOWN_QUERY_KEYS = [
  'q',
  'category',
  'minPrice',
  'maxPrice',
  'minRating',
  'shippingSpeed',
  'location',
  'sort',
  'page',
] as const;

/** The nine keys a fully populated `SearchParams` carries, in sorted order. */
const FULL_PARAM_KEYS = [
  'category',
  'location',
  'maxPriceCents',
  'minPriceCents',
  'minRating',
  'page',
  'q',
  'shippingSpeed',
  'sort',
];

describe('SEARCH_SORTS', () => {
  it('lists the four sort orders in the order the sort select presents them', () => {
    expect(SEARCH_SORTS).toEqual(['newest', 'price_asc', 'price_desc', 'rating_desc']);
  });
});

describe('parseSearchParams defaults and the pick step', () => {
  it('returns the newest sort and page one, with no other key, for an empty query', () => {
    const params = parseSearchParams({});
    expect(params).toEqual({ sort: 'newest', page: 1 });
    expect(Object.keys(params).sort()).toEqual(['page', 'sort']);
  });

  it('reads only the nine known query keys and drops marketing parameters', () => {
    const params = parseSearchParams({
      utm_source: 'newsletter',
      utm_campaign: 'spring',
      gclid: 'click-id',
      page: '2',
    });
    expect(params).toEqual({ sort: 'newest', page: 2 });
    expect(Object.keys(params).sort()).toEqual(['page', 'sort']);
  });

  it('never carries a card-shaped query key into the parsed params', () => {
    const params = parseSearchParams({
      cardNumber: 'card-data-must-never-be-submitted',
      cvc: 'card-data-must-never-be-submitted',
      q: 'mug',
    });
    expect(params).toEqual({ sort: 'newest', page: 1, q: 'mug' });
    expect(Object.keys(params).sort()).toEqual(['page', 'q', 'sort']);
  });

  it('leaves the caller’s search params object untouched', () => {
    const frozen = Object.freeze<RawSearchParams>({ q: 'mug', utm_source: 'newsletter' });
    expect(parseSearchParams(frozen)).toEqual({ sort: 'newest', page: 1, q: 'mug' });
    expect(Object.keys(frozen)).toEqual(['q', 'utm_source']);
    expect(frozen).toEqual({ q: 'mug', utm_source: 'newsletter' });

    const mutable: RawSearchParams = { q: 'mug', minPrice: '10', utm_source: 'newsletter' };
    expect(parseSearchParams(mutable)).toEqual({
      sort: 'newest',
      page: 1,
      q: 'mug',
      minPriceCents: 1000,
    });
    expect(mutable).toEqual({ q: 'mug', minPrice: '10', utm_source: 'newsletter' });
  });

  it('treats an empty string for any of the nine query keys as absent', () => {
    const query: RawSearchParams = Object.fromEntries(
      KNOWN_QUERY_KEYS.map((key) => [key, ''] as const),
    );
    expect(KNOWN_QUERY_KEYS).toHaveLength(9);
    expect(parseSearchParams(query)).toEqual({ sort: 'newest', page: 1 });
  });

  it('treats an undefined value for a known key as absent', () => {
    const query: RawSearchParams = { q: undefined, sort: undefined, page: undefined };
    expect(parseSearchParams(query)).toEqual({ sort: 'newest', page: 1 });
  });

  it('maps every one of the nine keys of a fully populated valid query', () => {
    const query: RawSearchParams = {
      q: '  ceramic mug  ',
      category: 'kitchen-dining',
      minPrice: '10',
      maxPrice: '25.50',
      minRating: '4',
      shippingSpeed: speedAt(0),
      location: '  Portland  ',
      sort: 'price_asc',
      page: '2',
    };
    expect(Object.keys(query).sort()).toEqual([...KNOWN_QUERY_KEYS].sort());

    const params = parseSearchParams(query);

    expect(params).toEqual({
      q: 'ceramic mug',
      category: 'kitchen-dining',
      minPriceCents: 1000,
      maxPriceCents: 2550,
      minRating: 4,
      shippingSpeed: speedAt(0),
      location: 'Portland',
      sort: 'price_asc',
      page: 2,
    });
    expect(Object.keys(params).sort()).toEqual(FULL_PARAM_KEYS);
    expect(params).not.toHaveProperty('minPrice');
    expect(params).not.toHaveProperty('maxPrice');
  });
});

describe('parseSearchParams conversions', () => {
  const priceConversions: Array<[string, number]> = [
    ['10', 1000],
    ['25.50', 2550],
    ['0', 0],
    ['0.99', 99],
    ['12.5', 1250],
    [' 7.25 ', 725],
  ];

  it.each(priceConversions)('converts the dollar bound %j to %d cents', (price, cents) => {
    const params = parseSearchParams({ minPrice: price, maxPrice: price });
    expect(params).toEqual({
      sort: 'newest',
      page: 1,
      minPriceCents: cents,
      maxPriceCents: cents,
    });
    expect(params).not.toHaveProperty('minPrice');
    expect(params).not.toHaveProperty('maxPrice');
  });

  it('canonicalises the category slug to lowercase', () => {
    expect(parseSearchParams({ category: 'Kitchen-Dining' })).toEqual({
      sort: 'newest',
      page: 1,
      category: 'kitchen-dining',
    });
  });
});

describe('parseSearchParams degrades invalid values instead of throwing', () => {
  const invalidRatings = ['0', '9', '-2', 'abc', '4.5', '   '];
  it.each(invalidRatings)('drops the out-of-range or non-numeric rating %j', (minRating) => {
    const params = parseSearchParams({ minRating });
    expect(params).toEqual({ sort: 'newest', page: 1 });
    expect(params).not.toHaveProperty('minRating');
  });

  const validRatings: Array<[string, number]> = [
    ['1', 1],
    ['4', 4],
    ['5', 5],
  ];
  it.each(validRatings)('keeps the valid rating %s as the number %d', (minRating, expected) => {
    expect(parseSearchParams({ minRating })).toEqual({
      sort: 'newest',
      page: 1,
      minRating: expected,
    });
  });

  const invalidPages = [
    'abc',
    '0',
    '-3',
    '1.5',
    'Infinity',
    '999999999999999999999',
    String(MAX_SEARCH_PAGE + 1),
  ];
  it.each(invalidPages)('falls back to page one for the invalid page %j', (page) => {
    expect(parseSearchParams({ page })).toEqual({ sort: 'newest', page: 1 });
  });

  const validPages: Array<[string, number]> = [
    ['1', 1],
    ['3', 3],
    ['24', 24],
    [String(MAX_SEARCH_PAGE), MAX_SEARCH_PAGE],
  ];
  it.each(validPages)('keeps the valid page %s as the number %d', (page, expected) => {
    expect(parseSearchParams({ page })).toEqual({ sort: 'newest', page: expected });
  });

  it.each(['bogus', 'price_ascending', 'DROP TABLE', 'NEWEST'])(
    'falls back to the newest sort for the unknown sort %j',
    (sort) => {
      expect(parseSearchParams({ sort })).toEqual({ sort: 'newest', page: 1 });
    },
  );

  it.each([...SEARCH_SORTS])('keeps the valid sort %s', (sort) => {
    expect(parseSearchParams({ sort })).toEqual({ sort, page: 1 });
  });

  it.each(['TELEPORT', 'express'])('drops the unknown shipping speed %j', (shippingSpeed) => {
    const params = parseSearchParams({ shippingSpeed });
    expect(params).toEqual({ sort: 'newest', page: 1 });
    expect(params).not.toHaveProperty('shippingSpeed');
  });

  it.each([...SHIPPING_SPEEDS])('keeps the valid shipping speed %s', (shippingSpeed) => {
    expect(parseSearchParams({ shippingSpeed })).toEqual({
      sort: 'newest',
      page: 1,
      shippingSpeed,
    });
  });

  const invalidCategories = ['Bad Slug', 'ab', 'double--hyphen', 'a'.repeat(61)];
  it.each(invalidCategories)('drops the malformed category slug %j', (category) => {
    const params = parseSearchParams({ category });
    expect(params).toEqual({ sort: 'newest', page: 1 });
    expect(params).not.toHaveProperty('category');
  });

  it.each(['kitchen', 'kitchen-dining'])('keeps the valid category slug %s', (category) => {
    expect(parseSearchParams({ category })).toEqual({ sort: 'newest', page: 1, category });
  });

  const invalidPrices = ['free', '-5', '10.999', '..', '1'.repeat(21), '   '];
  it.each(invalidPrices)('drops the unparseable price bound %j from both bounds', (price) => {
    const params = parseSearchParams({ minPrice: price, maxPrice: price });
    expect(params).toEqual({ sort: 'newest', page: 1 });
    expect(params).not.toHaveProperty('minPriceCents');
    expect(params).not.toHaveProperty('maxPriceCents');
  });

  it('drops an over-long free-text term instead of truncating it', () => {
    const term = 'x'.repeat(200);
    expect(parseSearchParams({ q: 'x'.repeat(201) })).toEqual({ sort: 'newest', page: 1 });
    expect(parseSearchParams({ q: term })).toEqual({ sort: 'newest', page: 1, q: term });
  });

  it('drops an over-long location instead of truncating it', () => {
    const location = 'y'.repeat(120);
    expect(parseSearchParams({ location: 'y'.repeat(121) })).toEqual({ sort: 'newest', page: 1 });
    expect(parseSearchParams({ location })).toEqual({ sort: 'newest', page: 1, location });
  });

  it.each(['   ', '\t\n'])('drops the whitespace-only term and location %j', (blank) => {
    const params = parseSearchParams({ q: blank, location: blank });
    expect(params).toEqual({ sort: 'newest', page: 1 });
    expect(params).not.toHaveProperty('q');
    expect(params).not.toHaveProperty('location');
  });
});

describe('parseSearchParams repeated parameters', () => {
  it('takes the first element of a repeated query parameter', () => {
    const params = parseSearchParams({
      q: ['mug', 'bowl'],
      page: ['2', '3'],
      shippingSpeed: [speedAt(0), speedAt(1)],
    });
    expect(params).toEqual({
      sort: 'newest',
      page: 2,
      q: 'mug',
      shippingSpeed: speedAt(0),
    });
  });

  it('treats an empty array value as absent', () => {
    const params = parseSearchParams({ q: [], page: [] });
    expect(params).toEqual({ sort: 'newest', page: 1 });
    expect(params).not.toHaveProperty('q');
  });
});

describe('parseSearchParams price range', () => {
  it('passes an inverted price range through without swapping or rejecting it', () => {
    const params = parseSearchParams({ minPrice: '25', maxPrice: '10' });
    expect(params).toEqual({
      sort: 'newest',
      page: 1,
      minPriceCents: 2500,
      maxPriceCents: 1000,
    });
  });
});

describe('parseSearchParams never throws', () => {
  const malformed: Array<[string, RawSearchParams]> = [
    [
      'every filter malformed at once',
      {
        q: 'x'.repeat(500),
        minPrice: 'free',
        maxPrice: '..',
        page: 'abc',
        minRating: '-2',
        sort: 'DROP TABLE',
        shippingSpeed: '\\',
        location: '\u0000',
      },
    ],
    ['repeated parameters with a conflicting second entry', { q: ['a', 'b'], page: ['2', 'x'] }],
    [
      'thirty unknown keys',
      Object.fromEntries(
        Array.from({ length: 30 }, (_, index) => [`unknown_${index}`, `value-${index}`] as const),
      ),
    ],
  ];

  it.each(malformed)('returns usable params for %s', (_label, input) => {
    expect(() => parseSearchParams(input)).not.toThrow();
    const params = parseSearchParams(input);
    expect(SEARCH_SORTS).toContain(params.sort);
    expect(Number.isInteger(params.page)).toBe(true);
    expect(params.page).toBeGreaterThanOrEqual(1);
  });
});

describe('SearchParams contract', () => {
  it('returns a value typed as SearchParams with sort and page always resolved', () => {
    const params: SearchParams = parseSearchParams({ q: 'mug' });
    const sort: SearchSort = params.sort;
    expect(params).toEqual({ sort: 'newest', page: 1, q: 'mug' });
    expect(SEARCH_SORTS).toContain(sort);
    expect(params.page).toBe(1);
  });
});

describe('searchParamsSchema', () => {
  const cardKeys = ['cardNumber', 'card_number', 'cvc', 'cvv', 'expMonth', 'cardholderName'];

  it('accepts an empty query and resolves the newest sort and page one', () => {
    expect(searchParamsSchema.parse({})).toEqual({ sort: 'newest', page: 1 });
  });

  it('accepts a valid query alongside the defaults', () => {
    const result = searchParamsSchema.safeParse({ q: 'mug' });
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error('expected searchParamsSchema to accept a valid query');
    }
    expect(result.data).toEqual({ sort: 'newest', page: 1, q: 'mug' });
  });

  it.each(cardKeys)('rejects the card-shaped key %s as an unrecognized key', (key) => {
    const result = searchParamsSchema.safeParse({ [key]: 'card-data-must-never-be-submitted' });
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error(`expected searchParamsSchema to reject the key ${key}`);
    }
    const namedKeys = result.error.issues.flatMap((issue) =>
      issue.code === 'unrecognized_keys' ? issue.keys : [],
    );
    expect(namedKeys).toContain(key);
  });

  it('rejects an unknown key even beside an otherwise valid query', () => {
    const result = searchParamsSchema.safeParse({
      q: 'mug',
      cardNumber: 'card-data-must-never-be-submitted',
    });
    expect(result.success).toBe(false);
  });
});
