import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ALLOWED_IMAGE_FORMATS, MAX_PRODUCT_IMAGES, MAX_UPLOAD_BYTES } from '@/lib/constants';
import {
  priceCentsSchema,
  productFormSchema,
  productIdSchema,
  productImageSchema,
  productStatusSchema,
  productVariantSchema,
  uploadedAssetSchema,
} from '@/lib/validations/product';

/** Parses `input` with `schema`, asserts it is rejected, and returns the issues. */
function issuesOf(schema: z.ZodTypeAny, input: unknown): z.ZodIssue[] {
  const result = schema.safeParse(input);
  expect(result.success).toBe(false);
  return result.success ? [] : result.error.issues;
}

/** Returns the first issue the schema raises for `field`. */
function issueAt(schema: z.ZodTypeAny, input: unknown, field: string): z.ZodIssue | undefined {
  return issuesOf(schema, input).find((issue) => issue.path.join('.') === field);
}

/** Returns the message the schema raises for `field`, or undefined when the field passed. */
function messageAt(schema: z.ZodTypeAny, input: unknown, field: string): string | undefined {
  return issueAt(schema, input, field)?.message;
}

/** Returns every issue the schema raises at or under the top-level field `field`. */
function issuesUnder(schema: z.ZodTypeAny, input: unknown, field: string): z.ZodIssue[] {
  return issuesOf(schema, input).filter((issue) => issue.path[0] === field);
}

const validOptions = { Size: 'M', Color: 'Blue' };

const validForm = {
  title: 'Speckled Stoneware Mug',
  description: 'A hand-thrown stoneware mug with a speckled glaze, made to order.',
  categoryId: 'category-1',
  priceCents: '24.00',
  optionNames: ['Size', 'Color'],
  variants: [{ options: validOptions, priceCents: '24.00', stock: '3' }],
  images: [
    {
      publicId: 'shops/shop-1/mug',
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/mug.jpg',
    },
  ],
  shippingRateIds: ['rate-1'],
};

describe('priceCentsSchema', () => {
  it('accepts an already-integer cent count', () => {
    expect(priceCentsSchema.parse(100)).toBe(100);
    expect(priceCentsSchema.parse(12345)).toBe(12345);
  });

  it.each([
    ['12.50', 1250],
    ['12.5', 1250],
    ['12', 1200],
    [' 19.99 ', 1999],
    ['1.00', 100],
  ])('parses the dollar string %j into %i cents', (input, expected) => {
    const parsed = priceCentsSchema.parse(input);

    expect(parsed).toBe(expected);
    expect(Number.isInteger(parsed)).toBe(true);
  });

  it.each([0, 99, -100, '0', '0.50', '0.99'])('rejects %j below the $1.00 floor', (input) => {
    expect(messageAt(priceCentsSchema, input, '')).toBe('Price must be at least $1.00');
  });

  it.each([12.5, 100.01, -0.5])('rejects the fractional cent count %d', (input) => {
    expect(issuesOf(priceCentsSchema, input).length).toBeGreaterThan(0);
  });

  it('accepts the int4 ceiling and rejects a value above it, numeric or string', () => {
    expect(priceCentsSchema.parse(2147483647)).toBe(2147483647);
    expect(priceCentsSchema.parse('21474836.47')).toBe(2147483647);
    expect(messageAt(priceCentsSchema, 2147483648, '')).toBe('Price is too large');
    expect(messageAt(priceCentsSchema, '21474836.48', '')).toBe('Price is too large');
  });

  it.each(['abc', '12.345', '1e3', '-5', '12,50', '$12.50', '12.', '99999999999999999999'])(
    'rejects the unparseable dollar string %j with the documented message',
    (input) => {
      expect(messageAt(priceCentsSchema, input, '')).toBe('Enter a price such as 12.50');
    },
  );

  it.each(['', '   '])('rejects the blank string %j', (input) => {
    expect(issuesOf(priceCentsSchema, input).length).toBeGreaterThan(0);
  });

  it.each([null, undefined, true, {}, []])('rejects the non-price value %j', (input) => {
    expect(issuesOf(priceCentsSchema, input).length).toBeGreaterThan(0);
  });
});

describe('uploadedAssetSchema', () => {
  const valid = { publicId: 'shops/shop-1/mug', url: 'https://res.cloudinary.com/x/image/upload/mug' };
  /** The accepted url padded to `length` characters, so a length bound is pinned on a valid shape. */
  const urlOfLength = (length: number) => `${valid.url}${'a'.repeat(length - valid.url.length)}`;

  it('accepts the two required identifiers and resolves omitted dimensions to absent', () => {
    const parsed = uploadedAssetSchema.parse(valid);

    expect(parsed).toEqual(valid);
    expect(parsed.width).toBeUndefined();
    expect(parsed.height).toBeUndefined();
  });

  it('accepts positive integer dimensions', () => {
    expect(uploadedAssetSchema.parse({ ...valid, width: 800, height: 600 })).toEqual({
      ...valid,
      width: 800,
      height: 600,
    });
  });

  it.each([
    ['an empty public id', { ...valid, publicId: '' }],
    ['a public id over 255 characters', { ...valid, publicId: 'a'.repeat(256) }],
    ['an empty url', { ...valid, url: '' }],
    ['a url over 2048 characters', { ...valid, url: urlOfLength(2049) }],
    ['a zero width', { ...valid, width: 0 }],
    ['a negative width', { ...valid, width: -1 }],
    ['a fractional width', { ...valid, width: 100.5 }],
    ['a width above the int4 ceiling', { ...valid, width: 2147483648 }],
    ['a zero height', { ...valid, height: 0 }],
    ['a fractional height', { ...valid, height: 2.5 }],
    ['a height above the int4 ceiling', { ...valid, height: 2147483648 }],
    ['a missing public id', { url: valid.url }],
    ['a missing url', { publicId: valid.publicId }],
  ])('rejects %s', (_label, input) => {
    expect(issuesOf(uploadedAssetSchema, input).length).toBeGreaterThan(0);
  });

  it('accepts both identifiers at their maximum lengths', () => {
    const url = urlOfLength(2048);

    expect(url).toHaveLength(2048);
    expect(uploadedAssetSchema.parse({ publicId: 'a'.repeat(255), url })).toMatchObject({
      publicId: 'a'.repeat(255),
      url,
    });
  });

  it('rejects an unknown key rather than silently stripping it', () => {
    const issues = issuesOf(uploadedAssetSchema, { ...valid, cloudName: 'placeholder-cloud' });

    expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
  });

  it.each([
    ['a Cloudinary delivery URL', 'https://res.cloudinary.com/placeholder-cloud/image/upload/shops/shop-1/mug.jpg'],
    [
      'a transformed Cloudinary delivery URL',
      'https://res.cloudinary.com/placeholder-cloud/image/upload/f_auto,q_auto,c_fill,w_800/shops/shop-1/mug.jpg',
    ],
    ['a seeded product placeholder', '/seed/product-02.svg'],
    ['a seeded shop logo placeholder', '/seed/shop-logo-01.svg'],
  ])('accepts %s as a url', (_label, url) => {
    expect(uploadedAssetSchema.parse({ ...valid, url }).url).toBe(url);
  });

  it.each([
    ['a foreign host', 'https://attacker.example/pixel.gif'],
    ['plain http on the Cloudinary host', 'http://res.cloudinary.com/x/image/upload/mug'],
    ['a look-alike host', 'https://res.cloudinary.com.evil.example/x/image/upload/mug'],
    ['a bare Cloudinary host', 'https://res.cloudinary.com/'],
    ['a Cloudinary URL with no delivery path', 'https://res.cloudinary.com/x/mug'],
    ['an empty delivery path', 'https://res.cloudinary.com/x/image/upload/'],
    ['a seeded path with an extra segment', '/seed/nested/product-02.svg'],
    ['a seeded path that is not an svg', '/seed/product-02.png'],
  ])('rejects %s on the url field', (_label, url) => {
    expect(issueAt(uploadedAssetSchema, { ...valid, url }, 'url')).toBeDefined();
  });

  it('treats the byte size and format as optional and accepts the upload cap', () => {
    const parsed = uploadedAssetSchema.parse(valid);

    expect(parsed.bytes).toBeUndefined();
    expect(parsed.format).toBeUndefined();
    expect(uploadedAssetSchema.parse({ ...valid, bytes: 1 }).bytes).toBe(1);
    expect(uploadedAssetSchema.parse({ ...valid, bytes: MAX_UPLOAD_BYTES }).bytes).toBe(MAX_UPLOAD_BYTES);
  });

  it.each([0, -1, 1.5, MAX_UPLOAD_BYTES + 1])('rejects the byte size %j on the bytes field', (bytes) => {
    expect(issueAt(uploadedAssetSchema, { ...valid, bytes }, 'bytes')).toBeDefined();
  });

  it.each(ALLOWED_IMAGE_FORMATS)('accepts the %s format', (format) => {
    expect(uploadedAssetSchema.parse({ ...valid, format }).format).toBe(format);
  });

  it('rejects an unsupported format on the format field', () => {
    expect(issueAt(uploadedAssetSchema, { ...valid, format: 'gif' }, 'format')).toBeDefined();
  });
});

describe('productImageSchema', () => {
  const valid = { publicId: 'shops/shop-1/mug', url: 'https://res.cloudinary.com/x/image/upload/mug' };

  it('accepts a stored photo with position and alt text', () => {
    expect(productImageSchema.parse({ ...valid, position: 0, altText: '  A speckled mug  ' })).toEqual({
      ...valid,
      position: 0,
      altText: 'A speckled mug',
    });
  });

  it('resolves omitted position and alt text to absent', () => {
    const parsed = productImageSchema.parse(valid);

    expect(parsed.position).toBeUndefined();
    expect(parsed.altText).toBeUndefined();
  });

  it.each(['', '   '])('treats the blank alt text %j as absent', (altText) => {
    expect(productImageSchema.parse({ ...valid, altText }).altText).toBeUndefined();
  });

  it('bounds the alt text at 200 characters and the position at zero or more', () => {
    expect(productImageSchema.parse({ ...valid, altText: 'a'.repeat(200) }).altText).toHaveLength(200);
    expect(issueAt(productImageSchema, { ...valid, altText: 'a'.repeat(201) }, 'altText')).toBeDefined();
    expect(issueAt(productImageSchema, { ...valid, position: -1 }, 'position')).toBeDefined();
    expect(issueAt(productImageSchema, { ...valid, position: 1.5 }, 'position')).toBeDefined();
    expect(productImageSchema.parse({ ...valid, position: 7 }).position).toBe(7);
  });

  it.each([
    ['an empty public id', { ...valid, publicId: '' }],
    ['a missing url', { publicId: valid.publicId }],
  ])('inherits the asset contract, rejecting %s', (_label, input) => {
    expect(issuesOf(productImageSchema, input).length).toBeGreaterThan(0);
  });

  it('bounds the position at the int4 ceiling', () => {
    expect(productImageSchema.parse({ ...valid, position: 2147483647 }).position).toBe(2147483647);
    expect(issueAt(productImageSchema, { ...valid, position: 2147483648 }, 'position')).toBeDefined();
  });

  it('inherits strictness, rejecting an unknown key', () => {
    const issues = issuesOf(productImageSchema, { ...valid, width: 800, transform: 'c_fill' });

    expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
  });

  it('inherits the optional byte size and format metadata, each still bounded', () => {
    const parsed = productImageSchema.parse({ ...valid, bytes: MAX_UPLOAD_BYTES, format: 'webp' });

    expect(parsed.bytes).toBe(MAX_UPLOAD_BYTES);
    expect(parsed.format).toBe('webp');
    expect(issueAt(productImageSchema, { ...valid, bytes: MAX_UPLOAD_BYTES + 1 }, 'bytes')).toBeDefined();
    expect(issueAt(productImageSchema, { ...valid, format: 'gif' }, 'format')).toBeDefined();
  });
});

describe('productVariantSchema', () => {
  const valid = { options: validOptions, priceCents: 2400, stock: 3 };

  it('accepts option values, a price in cents and a stock count', () => {
    expect(productVariantSchema.parse(valid)).toEqual(valid);
  });

  it('trims option names and values and coerces the submitted price and stock text', () => {
    const parsed = productVariantSchema.parse({
      options: { ' Size ': '  M  ', Color: ' Blue ' },
      priceCents: ' 19.50 ',
      stock: '4',
      sku: '  MUG-BLUE-M  ',
    });

    expect(parsed).toEqual({
      options: { Size: 'M', Color: 'Blue' },
      priceCents: 1950,
      stock: 4,
      sku: 'MUG-BLUE-M',
    });
  });

  it('allows a sold-out variant at zero stock', () => {
    expect(productVariantSchema.parse({ ...valid, stock: 0 }).stock).toBe(0);
    expect(productVariantSchema.parse({ ...valid, stock: '0' }).stock).toBe(0);
  });

  it.each([-1, '-1', 1.5, '1.5', 'many'])('rejects the stock value %j', (stock) => {
    expect(issueAt(productVariantSchema, { ...valid, stock }, 'stock')).toBeDefined();
  });

  it('accepts a digit string with surrounding whitespace as a stock count', () => {
    expect(productVariantSchema.parse({ ...valid, stock: ' 4 ' }).stock).toBe(4);
  });

  it.each(['', '   ', null, undefined, true, false])(
    'rejects the blank or non-numeric stock value %j at the stock field',
    (stock) => {
      expect(issueAt(productVariantSchema, { ...valid, stock }, 'stock')).toBeDefined();
    },
  );

  it('bounds the stock at the int4 ceiling', () => {
    expect(productVariantSchema.parse({ ...valid, stock: 2147483647 }).stock).toBe(2147483647);
    expect(productVariantSchema.parse({ ...valid, stock: '2147483647' }).stock).toBe(2147483647);
    expect(issueAt(productVariantSchema, { ...valid, stock: 2147483648 }, 'stock')).toBeDefined();
    expect(issueAt(productVariantSchema, { ...valid, stock: '2147483648' }, 'stock')).toBeDefined();
  });

  it.each([
    ['an empty option name', { '': 'M' }],
    ['an option name over 40 characters', { ['a'.repeat(41)]: 'M' }],
    ['an empty option value', { Size: '' }],
    ['a blank option value', { Size: '   ' }],
    ['an option value over 60 characters', { Size: 'a'.repeat(61) }],
  ])('rejects %s', (_label, options) => {
    expect(issuesUnder(productVariantSchema, { ...valid, options }, 'options').length).toBeGreaterThan(0);
  });

  it('accepts the option name and value bounds', () => {
    const parsed = productVariantSchema.parse({
      ...valid,
      options: { ['a'.repeat(40)]: 'b'.repeat(60) },
    });

    expect(parsed.options).toEqual({ ['a'.repeat(40)]: 'b'.repeat(60) });
  });

  it('applies the shared price contract to the variant price', () => {
    expect(productVariantSchema.parse({ ...valid, priceCents: '19.99' }).priceCents).toBe(1999);
    expect(messageAt(productVariantSchema, { ...valid, priceCents: '0.99' }, 'priceCents')).toBe(
      'Price must be at least $1.00',
    );
    expect(messageAt(productVariantSchema, { ...valid, priceCents: 'free' }, 'priceCents')).toBe(
      'Enter a price such as 12.50',
    );
  });

  it('treats an absent, empty or blank sku as absent and bounds it at 64 characters', () => {
    expect(productVariantSchema.parse(valid).sku).toBeUndefined();
    expect(productVariantSchema.parse({ ...valid, sku: '' }).sku).toBeUndefined();
    expect(productVariantSchema.parse({ ...valid, sku: '   ' }).sku).toBeUndefined();
    expect(productVariantSchema.parse({ ...valid, sku: 'a'.repeat(64) }).sku).toHaveLength(64);
    expect(issueAt(productVariantSchema, { ...valid, sku: 'a'.repeat(65) }, 'sku')).toBeDefined();
  });

  it('requires options, price and stock, and rejects an unknown key', () => {
    expect(issueAt(productVariantSchema, { priceCents: 2400, stock: 1 }, 'options')).toBeDefined();
    expect(issueAt(productVariantSchema, { options: validOptions, stock: 1 }, 'priceCents')).toBeDefined();
    expect(issueAt(productVariantSchema, { options: validOptions, priceCents: 2400 }, 'stock')).toBeDefined();
    expect(
      issuesOf(productVariantSchema, { ...valid, optionKey: 'size:m|color:blue' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('productFormSchema', () => {
  it('accepts a complete product and resolves the submitted values', () => {
    const parsed = productFormSchema.parse(validForm);

    expect(parsed.title).toBe('Speckled Stoneware Mug');
    expect(parsed.priceCents).toBe(2400);
    expect(parsed.variants[0]).toEqual({ options: validOptions, priceCents: 2400, stock: 3 });
    expect(parsed.images[0]).toEqual({
      publicId: 'shops/shop-1/mug',
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/mug.jpg',
    });
    expect(parsed.shippingRateIds).toEqual(['rate-1']);
  });

  it('accepts a draft-incomplete product with no image and no shipping rate', () => {
    const parsed = productFormSchema.parse({ ...validForm, images: [], shippingRateIds: [] });

    expect(parsed.images).toEqual([]);
    expect(parsed.shippingRateIds).toEqual([]);
  });

  it('trims the title and bounds it at 3 to 120 characters', () => {
    expect(productFormSchema.parse({ ...validForm, title: '  Handmade Mug  ' }).title).toBe('Handmade Mug');
    expect(productFormSchema.parse({ ...validForm, title: 'a'.repeat(3) }).title).toHaveLength(3);
    expect(productFormSchema.parse({ ...validForm, title: 'a'.repeat(120) }).title).toHaveLength(120);
    expect(issueAt(productFormSchema, { ...validForm, title: 'ab' }, 'title')).toBeDefined();
    expect(issueAt(productFormSchema, { ...validForm, title: '   ab   ' }, 'title')).toBeDefined();
    expect(issueAt(productFormSchema, { ...validForm, title: 'a'.repeat(121) }, 'title')).toBeDefined();
  });

  it('trims the description and bounds it at 20 to 5000 characters', () => {
    expect(productFormSchema.parse({ ...validForm, description: `  ${'a'.repeat(20)}  ` }).description).toBe(
      'a'.repeat(20),
    );
    expect(productFormSchema.parse({ ...validForm, description: 'a'.repeat(5000) }).description).toHaveLength(5000);
    expect(issueAt(productFormSchema, { ...validForm, description: 'a'.repeat(19) }, 'description')).toBeDefined();
    expect(
      issueAt(productFormSchema, { ...validForm, description: `  ${'a'.repeat(19)}  ` }, 'description'),
    ).toBeDefined();
    expect(
      issueAt(productFormSchema, { ...validForm, description: 'a'.repeat(5001) }, 'description'),
    ).toBeDefined();
  });

  it('requires a non-empty category id', () => {
    expect(issueAt(productFormSchema, { ...validForm, categoryId: '' }, 'categoryId')).toBeDefined();
    expect(productFormSchema.parse({ ...validForm, categoryId: 'cat-42' }).categoryId).toBe('cat-42');
  });

  it('applies the shared price contract to the product price', () => {
    expect(productFormSchema.parse({ ...validForm, priceCents: 2400 }).priceCents).toBe(2400);
    expect(messageAt(productFormSchema, { ...validForm, priceCents: '0.99' }, 'priceCents')).toBe(
      'Price must be at least $1.00',
    );
    expect(messageAt(productFormSchema, { ...validForm, priceCents: 'free' }, 'priceCents')).toBe(
      'Enter a price such as 12.50',
    );
  });

  it('trims the declared option names and requires them to be unique', () => {
    expect(productFormSchema.parse({ ...validForm, optionNames: [' Size ', ' Color '] }).optionNames).toEqual([
      'Size',
      'Color',
    ]);
    expect(messageAt(productFormSchema, { ...validForm, optionNames: ['Size', 'Size'] }, 'optionNames')).toBe(
      'Option names must be unique',
    );
    expect(issuesUnder(productFormSchema, { ...validForm, optionNames: [''] }, 'optionNames').length).toBeGreaterThan(
      0,
    );
    expect(
      issuesUnder(productFormSchema, { ...validForm, optionNames: ['a'.repeat(41)] }, 'optionNames').length,
    ).toBeGreaterThan(0);
  });

  it('requires at least one variant', () => {
    expect(issueAt(productFormSchema, { ...validForm, variants: [] }, 'variants')).toBeDefined();
  });

  it('accepts variants whose option names match the declared names in any order', () => {
    const parsed = productFormSchema.parse({
      ...validForm,
      optionNames: ['Size', 'Color'],
      variants: [
        { options: { Color: 'Blue', Size: 'M' }, priceCents: 2400, stock: 1 },
        { options: { Size: 'L', Color: 'Red' }, priceCents: '26.00', stock: '2' },
      ],
    });

    expect(parsed.variants).toHaveLength(2);
    expect(parsed.variants[1]?.priceCents).toBe(2600);
    expect(parsed.variants[1]?.stock).toBe(2);
  });

  it.each([
    ['a missing option name', ['Size', 'Color'], { Size: 'M' }],
    ['an extra option name', ['Size', 'Color'], { Size: 'M', Color: 'Blue', Material: 'Clay' }],
    ['a differently cased option name', ['Size', 'Color'], { size: 'M', color: 'Blue' }],
    ['an undeclared option', [], { Size: 'M' }],
    ['no option when one is declared', ['Size'], {}],
  ])('rejects a variant carrying %s', (_label, optionNames, options) => {
    const input = {
      ...validForm,
      optionNames,
      variants: [{ options, priceCents: 2400, stock: 1 }],
    };

    expect(issueAt(productFormSchema, input, 'variants')?.message).toBe(
      'Each variant must supply exactly the option names the product declares',
    );
  });

  it('reports a single issue however many variants mismatched', () => {
    const input = {
      ...validForm,
      variants: [
        { options: { Size: 'M' }, priceCents: 2400, stock: 1 },
        { options: { Size: 'L', Material: 'Clay' }, priceCents: 2400, stock: 1 },
      ],
    };

    const mismatches = issuesOf(productFormSchema, input).filter(
      (issue) => issue.message === 'Each variant must supply exactly the option names the product declares',
    );

    expect(mismatches).toHaveLength(1);
  });

  it('accepts the maximum number of images and rejects one more', () => {
    const image = { publicId: 'shops/shop-1/mug', url: 'https://res.cloudinary.com/x/image/upload/mug' };

    expect(
      productFormSchema.parse({ ...validForm, images: Array.from({ length: MAX_PRODUCT_IMAGES }, () => image) }).images,
    ).toHaveLength(MAX_PRODUCT_IMAGES);
    expect(
      issueAt(
        productFormSchema,
        { ...validForm, images: Array.from({ length: MAX_PRODUCT_IMAGES + 1 }, () => image) },
        'images',
      ),
    ).toBeDefined();
  });

  it('validates each image entry against the image contract', () => {
    const input = { ...validForm, images: [{ publicId: '', url: 'https://x/a.jpg' }] };

    expect(issuesUnder(productFormSchema, input, 'images').length).toBeGreaterThan(0);
  });

  it('requires every shipping rate id to be non-empty', () => {
    expect(productFormSchema.parse({ ...validForm, shippingRateIds: ['rate-1', 'rate-2'] }).shippingRateIds).toEqual([
      'rate-1',
      'rate-2',
    ]);
    expect(
      issuesUnder(productFormSchema, { ...validForm, shippingRateIds: [''] }, 'shippingRateIds').length,
    ).toBeGreaterThan(0);
  });

  it.each(['status', 'slug', 'shopId', 'stripeAccountId'])(
    'rejects the unknown key %s rather than silently stripping it',
    (key) => {
      const issues = issuesOf(productFormSchema, { ...validForm, [key]: 'client-supplied' });

      expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
    },
  );
});

describe('productStatusSchema', () => {
  it.each(['DRAFT', 'ACTIVE', 'ARCHIVED'])('accepts the %s status', (status) => {
    expect(productStatusSchema.parse({ productId: 'product-1', status })).toEqual({
      productId: 'product-1',
      status,
    });
  });

  it.each(['PUBLISHED', 'active', '', undefined])('rejects the status %j', (status) => {
    expect(issueAt(productStatusSchema, { productId: 'product-1', status }, 'status')).toBeDefined();
  });

  it('requires a non-empty product id and rejects an unknown key', () => {
    expect(issueAt(productStatusSchema, { productId: '', status: 'ACTIVE' }, 'productId')).toBeDefined();
    expect(issueAt(productStatusSchema, { status: 'ACTIVE' }, 'productId')).toBeDefined();
    expect(
      issuesOf(productStatusSchema, { productId: 'product-1', status: 'ACTIVE', reason: 'launch' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('productIdSchema', () => {
  it('accepts a non-empty product id', () => {
    expect(productIdSchema.parse({ productId: 'product-1' })).toEqual({ productId: 'product-1' });
  });

  it('requires a non-empty product id and rejects an unknown key', () => {
    expect(issueAt(productIdSchema, { productId: '' }, 'productId')).toBeDefined();
    expect(issueAt(productIdSchema, {}, 'productId')).toBeDefined();
    expect(
      issuesOf(productIdSchema, { productId: 'product-1', saved: true }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});
