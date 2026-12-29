import { cookies } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  clearGuestCartId,
  getOrCreateGuestCartId,
  readGuestCartId,
  writeGuestCartId,
} from '@/lib/cart-cookie';
import {
  ALLOWED_IMAGE_FORMATS,
  CARRIERS,
  CART_COOKIE_NAME,
  MAX_PRODUCT_IMAGES,
  MAX_UPLOAD_BYTES,
  SHIPPING_SPEEDS,
} from '@/lib/constants';
import { env } from '@/lib/env';
import {
  platformFeeSchema,
  resolveDisputeSchema,
  setUserRoleSchema,
  setUserSuspendedSchema,
} from '@/lib/validations/admin';
import { emailSchema, loginSchema, passwordSchema, registerSchema } from '@/lib/validations/auth';
import {
  addToCartSchema,
  removeCartItemSchema,
  setCartItemQuantitySchema,
} from '@/lib/validations/cart';
import {
  checkoutKeySchema,
  checkoutSchema,
  confirmPaymentSchema,
  deliverShopOrderSchema,
  openDisputeSchema,
  shipShopOrderSchema,
  shippingRateByShop,
  shopOrderIdSchema,
} from '@/lib/validations/checkout';
import {
  priceCentsSchema,
  productFormSchema,
  productIdSchema,
  productImageSchema,
  productStatusSchema,
  productVariantSchema,
  uploadedAssetSchema,
} from '@/lib/validations/product';
import { reviewSchema } from '@/lib/validations/review';
import {
  MAX_SEARCH_PAGE,
  SEARCH_SORTS,
  parseSearchParams,
  searchParamsSchema,
} from '@/lib/validations/search';
import {
  archiveShippingRateSchema,
  createShopSchema,
  shippingRateSchema,
  slugSchema,
  updateShopSettingsSchema,
} from '@/lib/validations/shop';

// Namespace imports of the eight validation modules so a case can enumerate every zod schema they
// export through one door: a schema added to any of them and left unclassified fails the PCI
// completeness case below.
import * as adminValidations from '@/lib/validations/admin';
import * as authValidations from '@/lib/validations/auth';
import * as cartValidations from '@/lib/validations/cart';
import * as checkoutValidations from '@/lib/validations/checkout';
import * as productValidations from '@/lib/validations/product';
import * as reviewValidations from '@/lib/validations/review';
import * as searchValidations from '@/lib/validations/search';
import * as shopValidations from '@/lib/validations/shop';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));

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

/** Parses `input` and returns the output as a plain record, failing the test on a rejection. */
function parsedRecord(schema: z.ZodTypeAny, input: unknown): Record<string, unknown> {
  const result = schema.safeParse(input);
  expect(result.success).toBe(true);
  return result.success ? (result.data as Record<string, unknown>) : {};
}

/**
 * Names every key the given issues report as unrecognized. Zod carries an unknown key on the
 * `unrecognized_keys` issue's own `keys` list at the object's path rather than as a path segment,
 * so this is how a refusal is attributed to the offending key rather than to some other field.
 */
function unrecognizedKeysOf(issues: z.ZodIssue[]): string[] {
  return issues.flatMap((issue) => (issue.code === 'unrecognized_keys' ? issue.keys : []));
}

/**
 * Card-shaped keys a payment form would carry. Card data never reaches this application - the
 * Stripe Payment Element collects it inside Stripe's own iframe - so no contract may accept one.
 */
const CARD_SHAPED_KEYS = [
  'cardNumber',
  'card_number',
  'cvc',
  'cvv',
  'exp',
  'expiry',
  'expMonth',
  'expYear',
  'cardholderName',
  'pan',
] as const;

describe('emailSchema', () => {
  it('trims surrounding whitespace and lowercases the address to one canonical form', () => {
    expect(emailSchema.parse('  Buyer@Example.COM  ')).toBe('buyer@example.com');
    expect(emailSchema.parse('buyer@example.com')).toBe('buyer@example.com');
  });

  const malformed: Array<[string, unknown]> = [
    ['an empty string', ''],
    ['an address with no @', 'buyer.example.com'],
    ['an address with no domain', 'buyer@'],
    ['a domain with no top-level label', 'buyer@example'],
    ['a non-string value', 42],
  ];

  it.each(malformed)('rejects %s', (_label, input) => {
    expect(issuesOf(emailSchema, input).length).toBeGreaterThan(0);
  });
});

describe('passwordSchema', () => {
  it('accepts the shortest and longest permitted passwords', () => {
    expect(passwordSchema.parse('12345678')).toBe('12345678');
    const longest = 'a'.repeat(255);
    expect(passwordSchema.parse(longest)).toBe(longest);
  });

  it('rejects a password shorter than eight characters with the documented message', () => {
    expect(messageAt(passwordSchema, '1234567', '')).toBe('Password must be at least 8 characters');
  });

  it('rejects a password longer than the stored-hash bound', () => {
    expect(issuesOf(passwordSchema, 'a'.repeat(256)).length).toBeGreaterThan(0);
  });

  it('preserves the typed value exactly so the same bytes are hashed', () => {
    expect(passwordSchema.parse('  Secret Pass  ')).toBe('  Secret Pass  ');
    expect(passwordSchema.parse('MiXeD CaSe')).toBe('MiXeD CaSe');
  });
});

describe('registerSchema', () => {
  const valid = { email: ' Buyer@Example.com ', name: '  Ada Lovelace  ', password: 'Password123!' };

  it('canonicalises the email and trims the name', () => {
    expect(registerSchema.parse(valid)).toEqual({
      email: 'buyer@example.com',
      name: 'Ada Lovelace',
      password: 'Password123!',
    });
  });

  it('requires a name and bounds its length', () => {
    expect(messageAt(registerSchema, { ...valid, name: '' }, 'name')).toBe('Enter your name');
    expect(messageAt(registerSchema, { ...valid, name: '   ' }, 'name')).toBe('Enter your name');
    expect(issuesOf(registerSchema, { ...valid, name: 'a'.repeat(81) }).length).toBeGreaterThan(0);
    expect(registerSchema.parse({ ...valid, name: 'a'.repeat(80) }).name).toBe('a'.repeat(80));
  });

  it('applies the password and email contracts to the registration payload', () => {
    expect(messageAt(registerSchema, { ...valid, password: 'short' }, 'password')).toBe(
      'Password must be at least 8 characters',
    );
    expect(issuesOf(registerSchema, { ...valid, email: 'not-an-email' }).length).toBeGreaterThan(0);
  });

  it('requires every field of the contract', () => {
    const { password: _password, ...withoutPassword } = valid;
    expect(issuesOf(registerSchema, withoutPassword).length).toBeGreaterThan(0);
    expect(issuesOf(registerSchema, { email: valid.email, name: valid.name }).length).toBeGreaterThan(0);
  });

  it('rejects an unknown key rather than silently stripping it', () => {
    const issues = issuesOf(registerSchema, { ...valid, confirmPassword: 'Password123!' });
    expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
    expect(issues[0]?.code).toBe('unrecognized_keys');
  });

  it.each(['confirmPassword', 'role'])('refuses the %s key the registration form never sends', (key) => {
    // A client-supplied role would let a registrant ask for ADMIN; the action derives the role
    // itself, so the key is an unrecognized-key error rather than a stripped field.
    const issues = issuesOf(registerSchema, { ...valid, [key]: 'ADMIN' });

    expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
  });

  it('reports field errors for exactly email, name and password', () => {
    const result = registerSchema.safeParse({ email: 'not-an-email', name: '', password: 'short' });

    expect(result.success).toBe(false);
    expect(result.success ? {} : Object.keys(result.error.flatten().fieldErrors).sort()).toEqual([
      'email',
      'name',
      'password',
    ]);
  });
});

describe('loginSchema', () => {
  const valid = { email: 'Buyer@Example.com', password: 'hunter2' };

  it('accepts a non-empty password and canonicalises the email', () => {
    expect(loginSchema.parse(valid)).toEqual({ email: 'buyer@example.com', password: 'hunter2' });
  });

  it('requires a non-empty password without imposing the registration minimum', () => {
    // A wrong or legacy password is refused by authentication, not by shape:
    // a single character is shaped correctly even though it could never register.
    expect(loginSchema.parse({ ...valid, password: 'x' }).password).toBe('x');
    expect(messageAt(loginSchema, { ...valid, password: '' }, 'password')).toBe('Enter your password');
  });

  it('rejects an unknown key', () => {
    expect(
      issuesOf(loginSchema, { ...valid, rememberMe: true }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });

  it.each(['rememberMe', 'role'])('refuses the %s key the sign-in form never sends', (key) => {
    expect(
      issuesOf(loginSchema, { ...valid, [key]: 'ADMIN' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('platformFeeSchema', () => {
  it('coerces the text the fee form submits into basis points', () => {
    expect(platformFeeSchema.parse({ bps: '1500' })).toEqual({ bps: 1500 });
    expect(platformFeeSchema.parse({ bps: 1500 })).toEqual({ bps: 1500 });
    expect(platformFeeSchema.parse({ bps: '0' })).toEqual({ bps: 0 });
  });

  it('accepts both ends of the administrative range', () => {
    expect(platformFeeSchema.parse({ bps: 0 }).bps).toBe(0);
    expect(platformFeeSchema.parse({ bps: 5000 }).bps).toBe(5000);
  });

  it.each([-1, 5001, 999999])('rejects %d basis points with the range message', (bps) => {
    expect(messageAt(platformFeeSchema, { bps }, 'bps')).toBe(
      'Commission must be between 0 and 5000 basis points',
    );
  });

  it('rejects a fractional or non-numeric rate', () => {
    expect(issuesOf(platformFeeSchema, { bps: 1500.5 }).length).toBeGreaterThan(0);
    expect(issuesOf(platformFeeSchema, { bps: 'fifteen percent' }).length).toBeGreaterThan(0);
    expect(issuesOf(platformFeeSchema, {}).length).toBeGreaterThan(0);
  });

  it.each([
    ['an empty string', ''],
    ['null', null],
  ])('refuses the blank commission %s with a field error instead of reading it as zero', (_label, bps) => {
    // An admin clearing the commission field must be told the value is missing:
    // a coercion that read the blank as zero would silently drop the fee to 0.00%.
    expect(platformFeeSchema.safeParse({ bps }).success).toBe(false);
    expect(issueAt(platformFeeSchema, { bps }, 'bps')).toBeDefined();
  });

  it('rejects an unknown key', () => {
    expect(
      issuesOf(platformFeeSchema, { bps: 1500, effectivePercent: '15.00' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('setUserSuspendedSchema', () => {
  it('accepts both suspension states for a non-empty user id', () => {
    expect(setUserSuspendedSchema.parse({ userId: 'user-1', suspended: true })).toEqual({
      userId: 'user-1',
      suspended: true,
    });
    expect(setUserSuspendedSchema.parse({ userId: 'user-1', suspended: false })).toEqual({
      userId: 'user-1',
      suspended: false,
    });
  });

  it('refuses a string flag instead of coercing "false" to true', () => {
    // A coercing boolean schema would read the string 'false' as true and suspend
    // the account, so the flag must be a real boolean.
    expect(issuesOf(setUserSuspendedSchema, { userId: 'user-1', suspended: 'false' }).length).toBeGreaterThan(0);
    expect(issuesOf(setUserSuspendedSchema, { userId: 'user-1', suspended: 'true' }).length).toBeGreaterThan(0);
    expect(issuesOf(setUserSuspendedSchema, { userId: 'user-1', suspended: 0 }).length).toBeGreaterThan(0);
  });

  it('requires a non-empty user id and rejects an unknown key', () => {
    expect(issuesOf(setUserSuspendedSchema, { userId: '', suspended: true }).length).toBeGreaterThan(0);
    expect(
      issuesOf(setUserSuspendedSchema, { userId: 'user-1', suspended: true, reason: 'abuse' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('setUserRoleSchema', () => {
  it.each(['BUYER', 'SELLER', 'ADMIN'])('accepts the %s role', (role) => {
    expect(setUserRoleSchema.parse({ userId: 'user-1', role })).toEqual({ userId: 'user-1', role });
  });

  it.each(['SUPERUSER', 'admin', 'ROOT', ''])('rejects the %s role', (role) => {
    expect(issueAt(setUserRoleSchema, { userId: 'user-1', role }, 'role')).toBeDefined();
  });

  it('requires a non-empty user id and rejects an unknown key', () => {
    expect(issuesOf(setUserRoleSchema, { userId: '', role: 'ADMIN' }).length).toBeGreaterThan(0);
    expect(
      issuesOf(setUserRoleSchema, { userId: 'user-1', role: 'ADMIN', promote: true }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('resolveDisputeSchema', () => {
  const valid = { disputeId: 'dispute-1', outcome: 'REFUND', note: 'Item never arrived.' };

  it('accepts both administrative outcomes and trims the note', () => {
    expect(resolveDisputeSchema.parse(valid)).toEqual(valid);
    expect(resolveDisputeSchema.parse({ ...valid, outcome: 'REJECT', note: '  No fault found.  ' })).toEqual({
      disputeId: 'dispute-1',
      outcome: 'REJECT',
      note: 'No fault found.',
    });
  });

  it('rejects an outcome outside the two the service maps', () => {
    expect(issueAt(resolveDisputeSchema, { ...valid, outcome: 'CANCEL' }, 'outcome')).toBeDefined();
    expect(issueAt(resolveDisputeSchema, { ...valid, outcome: 'refund' }, 'outcome')).toBeDefined();
  });

  it('requires a non-blank note and bounds its length', () => {
    expect(messageAt(resolveDisputeSchema, { ...valid, note: '' }, 'note')).toBe(
      'Add a short resolution note',
    );
    expect(messageAt(resolveDisputeSchema, { ...valid, note: '   ' }, 'note')).toBe(
      'Add a short resolution note',
    );
    expect(issuesOf(resolveDisputeSchema, { ...valid, note: 'a'.repeat(1001) }).length).toBeGreaterThan(0);
    expect(resolveDisputeSchema.parse({ ...valid, note: 'a'.repeat(1000) }).note).toHaveLength(1000);
  });

  it('requires a non-empty dispute id', () => {
    expect(issuesOf(resolveDisputeSchema, { ...valid, disputeId: '' }).length).toBeGreaterThan(0);
  });

  it('carries no amount field, because a dispute resolves to a full refund or nothing', () => {
    expect(
      issuesOf(resolveDisputeSchema, { ...valid, amountCents: 500 }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('reviewSchema', () => {
  const valid = { orderItemId: 'order-item-1', rating: 4, body: 'A lovely handmade mug.' };

  it('accepts a five-star and a one-star review', () => {
    expect(reviewSchema.parse({ ...valid, rating: 5 }).rating).toBe(5);
    expect(reviewSchema.parse({ ...valid, rating: 1 }).rating).toBe(1);
  });

  it('coerces the rating the star input submits', () => {
    expect(reviewSchema.parse({ ...valid, rating: '4' }).rating).toBe(4);
  });

  it.each([0, 6, 3.5, 'five', -1])('rejects the rating %j', (rating) => {
    expect(issueAt(reviewSchema, { ...valid, rating }, 'rating')).toBeDefined();
  });

  it('states the acceptable range when the rating is out of bounds', () => {
    expect(messageAt(reviewSchema, { ...valid, rating: 0 }, 'rating')).toBe('Choose a rating from 1 to 5');
    expect(messageAt(reviewSchema, { ...valid, rating: 6 }, 'rating')).toBe('Choose a rating from 1 to 5');
  });

  it('requires a body of at least ten characters after trimming', () => {
    expect(messageAt(reviewSchema, { ...valid, body: 'Nine char' }, 'body')).toBe(
      'Write at least 10 characters',
    );
    expect(messageAt(reviewSchema, { ...valid, body: '  123456789  ' }, 'body')).toBe(
      'Write at least 10 characters',
    );
    expect(reviewSchema.parse({ ...valid, body: '  1234567890  ' }).body).toBe('1234567890');
  });

  it('bounds the body at the documented maximum', () => {
    expect(issuesOf(reviewSchema, { ...valid, body: 'a'.repeat(2001) }).length).toBeGreaterThan(0);
    expect(reviewSchema.parse({ ...valid, body: 'a'.repeat(2000) }).body).toHaveLength(2000);
  });

  it('treats an absent, empty or blank title as no title', () => {
    expect(reviewSchema.parse(valid).title).toBeUndefined();
    expect(reviewSchema.parse({ ...valid, title: '' }).title).toBeUndefined();
    expect(reviewSchema.parse({ ...valid, title: '   ' }).title).toBeUndefined();
  });

  it('trims a supplied title and bounds it at 120 characters', () => {
    expect(reviewSchema.parse({ ...valid, title: '  Great mug  ' }).title).toBe('Great mug');
    expect(reviewSchema.parse({ ...valid, title: 'a'.repeat(120) }).title).toHaveLength(120);
    expect(issueAt(reviewSchema, { ...valid, title: 'a'.repeat(121) }, 'title')).toBeDefined();
  });

  it('requires a non-empty order item id', () => {
    expect(issuesOf(reviewSchema, { ...valid, orderItemId: '' }).length).toBeGreaterThan(0);
  });

  it('rejects an unknown key', () => {
    expect(
      issuesOf(reviewSchema, { ...valid, productId: 'product-1' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('PCI DSS: no schema accepts card-shaped data', () => {
  // Card data never reaches this application: the Payment Element iframe collects
  // it and Stripe returns only a PaymentIntent. A schema that quietly accepted a
  // card-shaped key would be the first place the boundary could leak.
  const cardKeys = CARD_SHAPED_KEYS;
  const cardValue = 'card-data-must-never-be-submitted';

  const productFormBase = {
    title: 'Speckled Stoneware Mug',
    description: 'A hand-thrown stoneware mug with a speckled glaze, made to order.',
    categoryId: 'category-1',
    priceCents: '24.00',
    optionNames: ['Size'],
    variants: [{ options: { Size: 'M' }, priceCents: '24.00', stock: '3' }],
    images: [
      { publicId: 'shops/shop-1/mug', url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/mug' },
    ],
    shippingRateIds: ['rate-1'],
  };

  const checkoutBase = {
    checkoutKey: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    shipToName: 'Ada Lovelace',
    shipToLine1: '123 Market Street',
    shipToCity: 'Portland',
    shipToRegion: 'Oregon',
    shipToPostalCode: '97201',
    shipToCountry: 'United States',
    shippingRateByShop: { 'shop-1': 'rate-1' },
  };

  const contracts: Array<[string, z.ZodTypeAny, Record<string, unknown>]> = [
    ['registerSchema', registerSchema, { email: 'buyer@example.com', name: 'Buyer', password: 'Password123!' }],
    ['loginSchema', loginSchema, { email: 'buyer@example.com', password: 'Password123!' }],
    [
      'reviewSchema',
      reviewSchema,
      { orderItemId: 'order-item-1', rating: 5, body: 'Beautiful workmanship.' },
    ],
    ['platformFeeSchema', platformFeeSchema, { bps: 1500 }],
    ['setUserSuspendedSchema', setUserSuspendedSchema, { userId: 'user-1', suspended: true }],
    ['setUserRoleSchema', setUserRoleSchema, { userId: 'user-1', role: 'SELLER' }],
    [
      'resolveDisputeSchema',
      resolveDisputeSchema,
      { disputeId: 'dispute-1', outcome: 'REJECT', note: 'No evidence supplied.' },
    ],
    ['addToCartSchema', addToCartSchema, { variantId: 'variant-1', quantity: 1 }],
    ['setCartItemQuantitySchema', setCartItemQuantitySchema, { variantId: 'variant-1', quantity: 2 }],
    ['removeCartItemSchema', removeCartItemSchema, { variantId: 'variant-1' }],
    ['checkoutSchema', checkoutSchema, checkoutBase],
    ['confirmPaymentSchema', confirmPaymentSchema, { orderId: 'order-1' }],
    ['shopOrderIdSchema', shopOrderIdSchema, { shopOrderId: 'shop-order-1' }],
    [
      'shipShopOrderSchema',
      shipShopOrderSchema,
      { shopOrderId: 'shop-order-1', carrier: CARRIERS[0], trackingNumber: '9400111899223197428490' },
    ],
    ['deliverShopOrderSchema', deliverShopOrderSchema, { shopOrderId: 'shop-order-1' }],
    [
      'openDisputeSchema',
      openDisputeSchema,
      { shopOrderId: 'shop-order-1', reason: 'The mug arrived cracked.' },
    ],
    [
      'uploadedAssetSchema',
      uploadedAssetSchema,
      { publicId: 'shops/shop-1/mug', url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/mug' },
    ],
    [
      'productImageSchema',
      productImageSchema,
      { publicId: 'shops/shop-1/mug', url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/mug' },
    ],
    [
      'productVariantSchema',
      productVariantSchema,
      { options: { Size: 'M' }, priceCents: 2400, stock: 1 },
    ],
    ['productFormSchema', productFormSchema, productFormBase],
    ['productStatusSchema', productStatusSchema, { productId: 'product-1', status: 'ACTIVE' }],
    ['productIdSchema', productIdSchema, { productId: 'product-1' }],
    [
      'createShopSchema',
      createShopSchema,
      {
        name: 'Clay & Co',
        slug: 'clay-co',
        locationCity: 'Portland',
        locationRegion: 'OR',
        locationCountry: 'US',
      },
    ],
    [
      'updateShopSettingsSchema',
      updateShopSettingsSchema,
      {
        name: 'Clay & Co',
        slug: 'clay-co',
        locationCity: 'Portland',
        locationRegion: 'OR',
        locationCountry: 'US',
      },
    ],
    [
      'shippingRateSchema',
      shippingRateSchema,
      { name: 'Standard post', speed: SHIPPING_SPEEDS[0], priceCents: 599, minDays: 2, maxDays: 5 },
    ],
    ['archiveShippingRateSchema', archiveShippingRateSchema, { id: 'rate-1' }],
    ['searchParamsSchema', searchParamsSchema, {}],
  ];

  it.each(contracts)(
    '%s accepts its own payload and rejects it with any card-shaped key named in the issues',
    (_name, schema, base) => {
      expect(schema.safeParse(base).success).toBe(true);
      for (const key of cardKeys) {
        const result = schema.safeParse({ ...base, [key]: cardValue });

        expect(result.success, `${_name} accepts ${key}`).toBe(false);
        const issues = result.success ? [] : result.error.issues;
        expect(unrecognizedKeysOf(issues), `${_name} names ${key}`).toContain(key);
      }
    },
  );

  it('accepts no card-shaped key in any exported object contract (R9)', () => {
    // One plainly named assertion of the PCI DSS invariant the whole block defends: every
    // contract rejects a card-shaped key and names that key, so a schema that quietly added
    // `cardNumber: z.string()` would fail here first.
    for (const [name, schema, base] of contracts) {
      for (const key of CARD_SHAPED_KEYS) {
        const result = schema.safeParse({ ...base, [key]: '4242424242424242' });

        expect(result.success, `${name} refuses ${key}`).toBe(false);
        expect(
          unrecognizedKeysOf(result.success ? [] : result.error.issues),
          `${name} reports ${key}`,
        ).toContain(key);
      }
    }
  });

  // `shippingRateByShop` is exported but cannot join the `contracts` list: it is an open record
  // whose keys are shop ids supplied as data, not declared field names, so a card-shaped key
  // handed to it is one more shop id rather than a field it accepts — the record declares no
  // card-shaped field because it declares no field names at all. The refusal of card-shaped data
  // therefore happens at the strict `checkoutSchema` around the map, which the `contracts` loop
  // above already exercises, and the record's own shape is pinned to shop id -> rate id here.
  it('shippingRateByShop is a record of non-empty shop ids to non-empty rate ids', () => {
    const innerSchema: z.ZodTypeAny =
      shippingRateByShop instanceof z.ZodEffects ? shippingRateByShop.innerType() : shippingRateByShop;

    expect(innerSchema).toBeInstanceOf(z.ZodRecord);
    const recordSchema = innerSchema as z.ZodRecord<z.ZodString, z.ZodString>;
    expect(recordSchema.keySchema).toBeInstanceOf(z.ZodString);
    expect(recordSchema.valueSchema).toBeInstanceOf(z.ZodString);
    // Both sides are opaque identifiers rather than named fields, and neither admits the empty
    // string: a card-shaped key is one more shop id the map never reads as card data.
    expect(recordSchema.keySchema.safeParse('').success).toBe(false);
    expect(recordSchema.valueSchema.safeParse('').success).toBe(false);
    expect(shippingRateByShop.safeParse({ 'shop-1': 'rate-1', 'shop-2': 'rate-2' }).success).toBe(true);
  });

  it('classifies every zod schema the eight validation modules export, with no stale entry (R9)', () => {
    // The group above proves the invariant per schema, so it is only as complete as its lists.
    // Enumerating the modules removes the reliance on those lists staying current: a schema added
    // to any of the eight modules and left unclassified shows up as an unclassified export, and a
    // classified name a module no longer exports shows up as a stale entry.
    const modules: Array<[string, Record<string, unknown>]> = [
      ['admin', adminValidations],
      ['auth', authValidations],
      ['cart', cartValidations],
      ['checkout', checkoutValidations],
      ['product', productValidations],
      ['review', reviewValidations],
      ['search', searchValidations],
      ['shop', shopValidations],
    ];

    const exported: Array<[string, string, z.ZodTypeAny]> = [];
    for (const [moduleName, moduleExports] of modules) {
      for (const [exportName, value] of Object.entries(moduleExports)) {
        if (value instanceof z.ZodType) {
          exported.push([moduleName, exportName, value]);
        }
      }
    }
    // Two modules exporting one schema name would let the name-keyed comparison below account for
    // both with one classification, so the names must be unique across the eight modules.
    expect(new Set(exported.map(([, name]) => name)).size, 'schema names are unique across modules').toBe(
      exported.length,
    );
    const exportedByName = new Map(exported.map(([, name, schema]) => [name, schema]));
    // `SEARCH_SORTS` and `parseSearchParams` are the two non-schema runtime exports; the
    // `instanceof` filter above leaves them out, so the enumeration holds schemas only.
    expect(exportedByName.has('SEARCH_SORTS')).toBe(false);
    expect(exportedByName.has('parseSearchParams')).toBe(false);

    const classified = new Map<string, z.ZodTypeAny>([
      ['shippingRateByShop', shippingRateByShop],
      ['emailSchema', emailSchema],
      ['passwordSchema', passwordSchema],
      ['slugSchema', slugSchema],
      ['priceCentsSchema', priceCentsSchema],
      ['checkoutKeySchema', checkoutKeySchema],
    ]);
    for (const [name, schema] of contracts) {
      classified.set(name, schema);
    }

    // Every exported schema has exactly one classification, and every classification names an
    // export that still exists.
    expect([...exportedByName.keys()].filter((name) => !classified.has(name))).toEqual([]);
    expect([...classified.keys()].filter((name) => !exportedByName.has(name))).toEqual([]);
    // Identity rather than name: a classification paired with a different schema object would
    // describe a schema no module exports.
    for (const [name, schema] of classified) {
      expect(exportedByName.get(name), `${name} is the exported schema`).toBe(schema);
    }
  });

  it.each([
    ['registerSchema', registerSchema, { email: 'maker@example.com', name: 'Ada Maker', password: 'password123' }],
    ['loginSchema', loginSchema, { email: 'maker@example.com', password: 'password123' }],
  ])(
    '%s names every refused card-shaped key in its flattened field errors',
    (_name, schema, base) => {
      for (const key of CARD_SHAPED_KEYS) {
        const result = schema.safeParse({ ...base, [key]: '4242424242424242' });

        expect(result.success).toBe(false);
        expect(JSON.stringify(result.success ? {} : result.error.flatten())).toContain(key);
      }
    },
  );

  it('declares no card-shaped field in any object schema', () => {
    const objectSchemas: Array<[string, z.ZodTypeAny]> = [
      ['registerSchema', registerSchema],
      ['loginSchema', loginSchema],
      ['reviewSchema', reviewSchema],
      ['platformFeeSchema', platformFeeSchema],
      ['setUserSuspendedSchema', setUserSuspendedSchema],
      ['setUserRoleSchema', setUserRoleSchema],
      ['resolveDisputeSchema', resolveDisputeSchema],
      ['addToCartSchema', addToCartSchema],
      ['setCartItemQuantitySchema', setCartItemQuantitySchema],
      ['removeCartItemSchema', removeCartItemSchema],
      ['checkoutSchema', checkoutSchema],
      ['confirmPaymentSchema', confirmPaymentSchema],
      ['shopOrderIdSchema', shopOrderIdSchema],
      ['shipShopOrderSchema', shipShopOrderSchema],
      ['deliverShopOrderSchema', deliverShopOrderSchema],
      ['openDisputeSchema', openDisputeSchema],
      ['uploadedAssetSchema', uploadedAssetSchema],
      ['productImageSchema', productImageSchema],
      ['productVariantSchema', productVariantSchema],
      ['productFormSchema', productFormSchema],
      ['productStatusSchema', productStatusSchema],
      ['productIdSchema', productIdSchema],
      ['createShopSchema', createShopSchema],
      ['updateShopSettingsSchema', updateShopSettingsSchema],
      ['shippingRateSchema', shippingRateSchema],
      ['archiveShippingRateSchema', archiveShippingRateSchema],
      ['searchParamsSchema', searchParamsSchema],
    ];

    for (const [name, schema] of objectSchemas) {
      // `productFormSchema` and `shippingRateSchema` are refined and `searchParamsSchema` is
      // transformed, so their object shapes sit behind the effect.
      const shape =
        schema instanceof z.ZodEffects
          ? (schema.innerType() as z.ZodObject<z.ZodRawShape>).shape
          : (schema as z.ZodObject<z.ZodRawShape>).shape;
      const keys = Object.keys(shape);
      expect(keys.length, `${name} declares fields`).toBeGreaterThan(0);
      for (const key of keys) {
        expect(key, `${name}.${key}`).not.toMatch(/card|cvc|cvv|pan\b|expir/i);
      }
    }
  });
});

// src/lib/validations/cart.ts
describe('addToCartSchema', () => {
  const valid = { variantId: 'variant-1' };

  it('defaults an omitted quantity to one', () => {
    expect(addToCartSchema.parse(valid)).toEqual({ variantId: 'variant-1', quantity: 1 });
  });

  it('coerces the quantity form data submits as text', () => {
    expect(addToCartSchema.parse({ ...valid, quantity: '3' })).toEqual({
      variantId: 'variant-1',
      quantity: 3,
    });
  });

  it('imposes no per-line ceiling, because a variant live stock is the only cap', () => {
    // A ceiling here would refuse a quantity that a well-stocked variant can fulfil;
    // the stock cap is enforced by the cart service against live stock.
    expect(addToCartSchema.parse({ ...valid, quantity: 50 }).quantity).toBe(50);
    expect(addToCartSchema.parse({ ...valid, quantity: '999' }).quantity).toBe(999);
  });

  it.each([0, -1, '0', '-2'])('rejects the quantity %j with the documented message', (quantity) => {
    expect(messageAt(addToCartSchema, { ...valid, quantity }, 'quantity')).toBe('Enter at least 1');
  });

  it.each([1.5, '1.5', '2.25'])('rejects the fractional quantity %j', (quantity) => {
    expect(messageAt(addToCartSchema, { ...valid, quantity }, 'quantity')).toBe('Enter a whole number');
  });

  it.each(['', '   ', 'two'])('rejects the non-numeric quantity %j', (quantity) => {
    expect(issueAt(addToCartSchema, { ...valid, quantity }, 'quantity')).toBeDefined();
  });

  it('requires a non-empty variant id', () => {
    expect(issueAt(addToCartSchema, { variantId: '' }, 'variantId')).toBeDefined();
    expect(issueAt(addToCartSchema, {}, 'variantId')).toBeDefined();
  });

  it('rejects an unknown key rather than silently stripping it', () => {
    const issues = issuesOf(addToCartSchema, { ...valid, priceCents: 100 });

    expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
  });
});

describe('setCartItemQuantitySchema', () => {
  const valid = { variantId: 'variant-1', quantity: '2' };

  it('coerces the submitted quantity and resolves it to an integer', () => {
    expect(setCartItemQuantitySchema.parse(valid)).toEqual({ variantId: 'variant-1', quantity: 2 });
    expect(setCartItemQuantitySchema.parse({ variantId: 'variant-1', quantity: 7 }).quantity).toBe(7);
  });

  it('requires the quantity rather than defaulting it', () => {
    expect(issueAt(setCartItemQuantitySchema, { variantId: 'variant-1' }, 'quantity')).toBeDefined();
  });

  it.each([0, -1, '0'])('rejects the quantity %j with the documented message', (quantity) => {
    expect(messageAt(setCartItemQuantitySchema, { ...valid, quantity }, 'quantity')).toBe(
      'Enter at least 1',
    );
  });

  it.each([1.5, '1.5'])('rejects the fractional quantity %j', (quantity) => {
    expect(messageAt(setCartItemQuantitySchema, { ...valid, quantity }, 'quantity')).toBe(
      'Enter a whole number',
    );
  });

  it('rejects a non-numeric quantity and an empty variant id', () => {
    expect(issueAt(setCartItemQuantitySchema, { ...valid, quantity: 'many' }, 'quantity')).toBeDefined();
    expect(issueAt(setCartItemQuantitySchema, { ...valid, variantId: '' }, 'variantId')).toBeDefined();
  });

  it('rejects an unknown key rather than silently stripping it', () => {
    const issues = issuesOf(setCartItemQuantitySchema, { ...valid, stock: 99 });

    expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
  });
});

describe('removeCartItemSchema', () => {
  it('accepts a non-empty variant id and nothing else', () => {
    expect(removeCartItemSchema.parse({ variantId: 'variant-1' })).toEqual({
      variantId: 'variant-1',
    });
  });

  it('requires a non-empty variant id', () => {
    expect(issueAt(removeCartItemSchema, { variantId: '' }, 'variantId')).toBeDefined();
    expect(issueAt(removeCartItemSchema, {}, 'variantId')).toBeDefined();
  });

  it('rejects an unknown key rather than silently stripping it', () => {
    const issues = issuesOf(removeCartItemSchema, { variantId: 'variant-1', quantity: 1 });

    expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
  });
});

// src/lib/validations/checkout.ts
/** Returns every issue raised at or under the top-level field `field`. */
function issuesUnder(schema: z.ZodTypeAny, input: unknown, field: string): z.ZodIssue[] {
  return issuesOf(schema, input).filter((issue) => issue.path[0] === field);
}

const CHECKOUT_KEY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

const validCheckout = {
  checkoutKey: CHECKOUT_KEY,
  shipToName: 'Ada Lovelace',
  shipToLine1: '123 Market Street',
  shipToCity: 'Portland',
  shipToRegion: 'Oregon',
  shipToPostalCode: '97201',
  shipToCountry: 'United States',
  shippingRateByShop: { 'shop-1': 'rate-1' },
};

describe('checkoutKeySchema', () => {
  it('accepts a UUID and rejects every other shape', () => {
    expect(checkoutKeySchema.parse(CHECKOUT_KEY)).toBe(CHECKOUT_KEY);
    expect(issueAt(checkoutKeySchema, 'not-a-uuid', '')).toBeDefined();
    expect(issueAt(checkoutKeySchema, '', '')).toBeDefined();
  });
});

describe('shippingRateByShop', () => {
  it('accepts one rate per shop and rejects an empty map', () => {
    const rates = { 'shop-1': 'rate-1', 'shop-2': 'rate-2' };

    expect(shippingRateByShop.parse(rates)).toEqual(rates);
    expect(issueAt(shippingRateByShop, {}, '')).toMatchObject({
      message: 'Choose a shipping rate for at least one shop',
    });
  });

  it.each([
    ['an empty shop id', { '': 'rate-1' }],
    ['an empty rate id', { 'shop-1': '' }],
    ['a non-string rate id', { 'shop-1': 42 }],
    ['a non-record value', 'rate-1'],
  ])('rejects %s', (_label, rates) => {
    expect(issuesOf(shippingRateByShop, rates).length).toBeGreaterThan(0);
  });
});

describe('checkoutSchema', () => {
  it('accepts a complete address and resolves the omitted optional fields to absent', () => {
    const parsed = checkoutSchema.parse(validCheckout);

    expect(parsed).toEqual(validCheckout);
    expect(parsed.shipToLine2).toBeUndefined();
    expect(parsed.shipToPhone).toBeUndefined();
  });

  it('trims every address field', () => {
    const padded = {
      ...validCheckout,
      shipToName: '  Ada Lovelace  ',
      shipToLine1: '  123 Market Street  ',
      shipToCity: '  Portland  ',
      shipToRegion: '  Oregon  ',
      shipToPostalCode: '  97201  ',
      shipToCountry: '  United States  ',
    };

    expect(checkoutSchema.parse(padded)).toEqual(validCheckout);
  });

  it('resolves an absent, empty or blank second address line to absent', () => {
    expect(checkoutSchema.parse(validCheckout).shipToLine2).toBeUndefined();
    expect(checkoutSchema.parse({ ...validCheckout, shipToLine2: '' }).shipToLine2).toBeUndefined();
    expect(checkoutSchema.parse({ ...validCheckout, shipToLine2: '   ' }).shipToLine2).toBeUndefined();
  });

  it('trims a supplied second address line and bounds it at 200 characters', () => {
    expect(checkoutSchema.parse({ ...validCheckout, shipToLine2: '  Apt 4  ' }).shipToLine2).toBe('Apt 4');
    expect(
      checkoutSchema.parse({ ...validCheckout, shipToLine2: 'a'.repeat(200) }).shipToLine2,
    ).toHaveLength(200);
    expect(issueAt(checkoutSchema, { ...validCheckout, shipToLine2: 'a'.repeat(201) }, 'shipToLine2')).toBeDefined();
  });

  it.each([undefined, '', '   '])('resolves the absent contact phone %j to absent', (shipToPhone) => {
    const input = shipToPhone === undefined ? validCheckout : { ...validCheckout, shipToPhone };

    expect(checkoutSchema.parse(input).shipToPhone).toBeUndefined();
  });

  it('accepts and trims the documented phone shapes', () => {
    expect(
      checkoutSchema.parse({ ...validCheckout, shipToPhone: '  +1 (503) 555-0100  ' }).shipToPhone,
    ).toBe('+1 (503) 555-0100');
    expect(checkoutSchema.parse({ ...validCheckout, shipToPhone: '555-0100' }).shipToPhone).toBe('555-0100');
    expect(checkoutSchema.parse({ ...validCheckout, shipToPhone: '5550100' }).shipToPhone).toBe('5550100');
    expect(
      checkoutSchema.parse({ ...validCheckout, shipToPhone: '1'.repeat(20) }).shipToPhone,
    ).toHaveLength(20);
  });

  it.each(['12345', '555-CALL-NOW', '1'.repeat(21), '555_0100', '555#0100'])(
    'rejects the malformed phone %j with the documented message',
    (shipToPhone) => {
      expect(messageAt(checkoutSchema, { ...validCheckout, shipToPhone }, 'shipToPhone')).toBe(
        'Enter a valid phone number',
      );
    },
  );

  it('rejects a non-string phone', () => {
    expect(issueAt(checkoutSchema, { ...validCheckout, shipToPhone: 5550100 }, 'shipToPhone')).toBeDefined();
  });

  it('rejects a checkout key that is not a UUID', () => {
    expect(issueAt(checkoutSchema, { ...validCheckout, checkoutKey: 'checkout-1' }, 'checkoutKey')).toBeDefined();
    expect(issueAt(checkoutSchema, { ...validCheckout, checkoutKey: '' }, 'checkoutKey')).toBeDefined();
  });

  it.each([
    ['shipToName', 'A', 'Enter the recipient name'],
    ['shipToLine1', 'ab', 'Enter the street address'],
    ['shipToCity', 'P', 'Enter the city'],
    ['shipToRegion', 'O', 'Enter the state or region'],
    ['shipToPostalCode', '9', 'Enter the postal code'],
    ['shipToCountry', 'U', 'Enter the country'],
  ] as const)('requires a usable %s with the documented message', (field, short, message) => {
    expect(messageAt(checkoutSchema, { ...validCheckout, [field]: short }, field)).toBe(message);
    // Whitespace is trimmed before the minimum applies.
    expect(messageAt(checkoutSchema, { ...validCheckout, [field]: `  ${short}  ` }, field)).toBe(message);
  });

  it.each([
    ['shipToName', 120],
    ['shipToLine1', 200],
    ['shipToCity', 100],
    ['shipToRegion', 100],
    ['shipToPostalCode', 20],
    ['shipToCountry', 56],
  ] as const)('accepts %s at its maximum of %d characters and rejects one more', (field, max) => {
    expect(checkoutSchema.parse({ ...validCheckout, [field]: 'a'.repeat(max) })[field]).toHaveLength(max);
    expect(issueAt(checkoutSchema, { ...validCheckout, [field]: 'a'.repeat(max + 1) }, field)).toBeDefined();
  });

  it('requires a shipping rate for at least one shop', () => {
    expect(messageAt(checkoutSchema, { ...validCheckout, shippingRateByShop: {} }, 'shippingRateByShop')).toBe(
      'Choose a shipping rate for at least one shop',
    );
  });

  it.each([
    ['an empty shop id', { '': 'rate-1' }],
    ['an empty rate id', { 'shop-1': '' }],
    ['a non-record value', 'rate-1'],
  ])('refuses a shipping rate map with %s', (_label, shippingRateByShopValue) => {
    expect(
      issuesUnder(checkoutSchema, { ...validCheckout, shippingRateByShop: shippingRateByShopValue }, 'shippingRateByShop')
        .length,
    ).toBeGreaterThan(0);
  });

  it.each(['totalCents', 'currency', 'paymentIntentId', 'stripePaymentMethodId', 'items'])(
    'rejects the unknown key %s rather than silently stripping it',
    (key) => {
      const issues = issuesOf(checkoutSchema, { ...validCheckout, [key]: 'client-supplied' });

      expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
    },
  );

  it('requires every address field', () => {
    for (const field of [
      'shipToName',
      'shipToLine1',
      'shipToCity',
      'shipToRegion',
      'shipToPostalCode',
      'shipToCountry',
    ] as const) {
      const { [field]: _omitted, ...withoutField } = validCheckout;
      expect(issueAt(checkoutSchema, withoutField, field)).toBeDefined();
    }
  });
});

describe('confirmPaymentSchema', () => {
  it('accepts a non-empty order id', () => {
    expect(confirmPaymentSchema.parse({ orderId: 'order-1' })).toEqual({ orderId: 'order-1' });
  });

  it('requires the order id and rejects an unknown key', () => {
    expect(issueAt(confirmPaymentSchema, {}, 'orderId')).toBeDefined();
    expect(issueAt(confirmPaymentSchema, { orderId: '' }, 'orderId')).toBeDefined();
    expect(
      issuesOf(confirmPaymentSchema, { orderId: 'order-1', paid: true }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('shopOrderIdSchema', () => {
  it('accepts a non-empty shop order id', () => {
    expect(shopOrderIdSchema.parse({ shopOrderId: 'shop-order-1' })).toEqual({
      shopOrderId: 'shop-order-1',
    });
  });

  it('requires the shop order id and rejects an unknown key', () => {
    expect(issueAt(shopOrderIdSchema, {}, 'shopOrderId')).toBeDefined();
    expect(issueAt(shopOrderIdSchema, { shopOrderId: '' }, 'shopOrderId')).toBeDefined();
    expect(
      issuesOf(shopOrderIdSchema, { shopOrderId: 'shop-order-1', force: true }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('shipShopOrderSchema', () => {
  const valid = {
    shopOrderId: 'shop-order-1',
    carrier: 'USPS',
    trackingNumber: '9400111899223197428490',
  };

  it.each([...CARRIERS])('accepts the %s carrier', (carrier) => {
    expect(shipShopOrderSchema.parse({ ...valid, carrier })).toEqual({ ...valid, carrier });
  });

  it.each(['PIGEON', 'usps', 'FedEx ', ''])('rejects the carrier %j', (carrier) => {
    expect(issueAt(shipShopOrderSchema, { ...valid, carrier }, 'carrier')).toBeDefined();
  });

  it('trims the tracking number and accepts its 4- and 64-character bounds', () => {
    expect(shipShopOrderSchema.parse({ ...valid, trackingNumber: '  9400111899  ' }).trackingNumber).toBe(
      '9400111899',
    );
    expect(shipShopOrderSchema.parse({ ...valid, trackingNumber: '1234' }).trackingNumber).toBe('1234');
    expect(
      shipShopOrderSchema.parse({ ...valid, trackingNumber: 'a'.repeat(64) }).trackingNumber,
    ).toHaveLength(64);
  });

  it('rejects a tracking number shorter than four characters with the documented message', () => {
    expect(messageAt(shipShopOrderSchema, { ...valid, trackingNumber: '123' }, 'trackingNumber')).toBe(
      'Enter the tracking number',
    );
    expect(messageAt(shipShopOrderSchema, { ...valid, trackingNumber: '  123  ' }, 'trackingNumber')).toBe(
      'Enter the tracking number',
    );
  });

  it('rejects a tracking number longer than 64 characters', () => {
    expect(issueAt(shipShopOrderSchema, { ...valid, trackingNumber: 'a'.repeat(65) }, 'trackingNumber')).toBeDefined();
  });

  it('requires the shop order id and rejects an unknown key', () => {
    expect(issueAt(shipShopOrderSchema, { ...valid, shopOrderId: '' }, 'shopOrderId')).toBeDefined();
    const { shopOrderId: _omitted, ...withoutShopOrderId } = valid;
    expect(issueAt(shipShopOrderSchema, withoutShopOrderId, 'shopOrderId')).toBeDefined();
    expect(
      issuesOf(shipShopOrderSchema, { ...valid, delivered: true }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('deliverShopOrderSchema', () => {
  it('accepts a non-empty shop order id', () => {
    expect(deliverShopOrderSchema.parse({ shopOrderId: 'shop-order-1' })).toEqual({
      shopOrderId: 'shop-order-1',
    });
  });

  it('is a distinct contract from the transfer retry schema', () => {
    expect(deliverShopOrderSchema).not.toBe(shopOrderIdSchema);
  });

  it('requires the shop order id and rejects an unknown key', () => {
    expect(issueAt(deliverShopOrderSchema, {}, 'shopOrderId')).toBeDefined();
    expect(issueAt(deliverShopOrderSchema, { shopOrderId: '' }, 'shopOrderId')).toBeDefined();
    expect(
      issuesOf(deliverShopOrderSchema, { shopOrderId: 'shop-order-1', carrier: 'UPS' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('openDisputeSchema', () => {
  const valid = { shopOrderId: 'shop-order-1', reason: 'The mug arrived cracked.' };

  it('accepts a non-empty reason and trims it', () => {
    expect(openDisputeSchema.parse(valid)).toEqual(valid);
    expect(openDisputeSchema.parse({ ...valid, reason: '  The mug arrived cracked.  ' }).reason).toBe(
      'The mug arrived cracked.',
    );
  });

  it('requires a reason of at least ten characters after trimming', () => {
    expect(messageAt(openDisputeSchema, { ...valid, reason: 'Too short' }, 'reason')).toBe(
      'Describe the problem in at least 10 characters',
    );
    expect(messageAt(openDisputeSchema, { ...valid, reason: '   nine char   ' }, 'reason')).toBe(
      'Describe the problem in at least 10 characters',
    );
    expect(openDisputeSchema.parse({ ...valid, reason: '1234567890' }).reason).toBe('1234567890');
  });

  it('bounds the reason at 1000 characters', () => {
    expect(openDisputeSchema.parse({ ...valid, reason: 'a'.repeat(1000) }).reason).toHaveLength(1000);
    expect(issueAt(openDisputeSchema, { ...valid, reason: 'a'.repeat(1001) }, 'reason')).toBeDefined();
  });

  it('requires the shop order id and rejects an unknown key', () => {
    expect(issueAt(openDisputeSchema, { ...valid, shopOrderId: '' }, 'shopOrderId')).toBeDefined();
    const { reason: _omitted, ...withoutReason } = valid;
    expect(issueAt(openDisputeSchema, withoutReason, 'reason')).toBeDefined();
    expect(
      issuesOf(openDisputeSchema, { ...valid, refundCents: 2400 }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

// src/lib/validations/product.ts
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

// src/lib/validations/shop.ts
const validShop = {
  name: 'Clay & Co',
  slug: 'clay-co',
  locationCity: 'Portland',
  locationRegion: 'OR',
  locationCountry: 'US',
};

const validAsset = {
  publicId: 'shops/shop-1/banner',
  url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/banner.jpg',
};

const validShippingRate = {
  name: 'Standard post',
  speed: SHIPPING_SPEEDS[0],
  priceCents: 599,
  minDays: 2,
  maxDays: 5,
};

describe('slugSchema', () => {
  it.each(['clay-co', 'clay-co-2', 'ab1', 'a'.repeat(60)])('accepts the slug %j', (slug) => {
    expect(slugSchema.parse(slug)).toBe(slug);
  });

  it('canonicalises case and surrounding whitespace into the stored form', () => {
    // The source lowercases ahead of the pattern check, so a typed 'Clay-Co' is stored as
    // 'clay-co' rather than refused; the stored value still matches the platform's slug pattern.
    expect(slugSchema.parse('Clay-Co')).toBe('clay-co');
    expect(slugSchema.parse('  Clay-Co  ')).toBe('clay-co');
  });

  it.each(['Bad Slug', 'clay_co', 'clay--co', '-clay', 'clay-', 'clay co'])(
    'rejects the malformed slug %j',
    (slug) => {
      expect(issuesOf(slugSchema, slug).length).toBeGreaterThan(0);
    },
  );

  it('bounds the slug between three and sixty characters', () => {
    expect(issuesOf(slugSchema, 'ab').length).toBeGreaterThan(0);
    expect(slugSchema.parse('abc')).toBe('abc');
    expect(issuesOf(slugSchema, 'a'.repeat(61)).length).toBeGreaterThan(0);
  });
});

const shopContracts: Array<[string, z.ZodTypeAny]> = [
  ['createShopSchema', createShopSchema],
  ['updateShopSettingsSchema', updateShopSettingsSchema],
];

describe.each(shopContracts)('%s', (_name, schema) => {
  it('accepts the identity and location of a storefront', () => {
    expect(parsedRecord(schema, validShop)).toEqual(validShop);
  });

  it('trims every supplied text field', () => {
    expect(
      parsedRecord(schema, {
        ...validShop,
        name: '  Clay & Co  ',
        locationCity: '  Portland  ',
        locationRegion: '  OR  ',
        locationCountry: '  US  ',
      }),
    ).toEqual(validShop);
  });

  it('bounds the shop name between two and eighty characters', () => {
    expect(issueAt(schema, { ...validShop, name: 'A' }, 'name')).toBeDefined();
    expect(parsedRecord(schema, { ...validShop, name: 'a'.repeat(80) }).name).toHaveLength(80);
    expect(issueAt(schema, { ...validShop, name: 'a'.repeat(81) }, 'name')).toBeDefined();
  });

  it('requires a slug that satisfies the storefront pattern', () => {
    expect(issueAt(schema, { ...validShop, slug: 'Bad Slug' }, 'slug')).toBeDefined();
    expect(issueAt(schema, { ...validShop, slug: 'ab' }, 'slug')).toBeDefined();
    expect(parsedRecord(schema, { ...validShop, slug: 'Clay-Co' }).slug).toBe('clay-co');
  });

  it('treats an absent, empty or blank about section as absent', () => {
    expect(parsedRecord(schema, validShop).about).toBeUndefined();
    expect(parsedRecord(schema, { ...validShop, about: '' }).about).toBeUndefined();
    expect(parsedRecord(schema, { ...validShop, about: '   ' }).about).toBeUndefined();
    expect(parsedRecord(schema, { ...validShop, about: '  Thrown by hand.  ' }).about).toBe(
      'Thrown by hand.',
    );
  });

  it('bounds the about section at 2000 characters', () => {
    expect(parsedRecord(schema, { ...validShop, about: 'a'.repeat(2000) }).about).toHaveLength(2000);
    expect(issueAt(schema, { ...validShop, about: 'a'.repeat(2001) }, 'about')).toBeDefined();
  });

  it('requires every location field and bounds the country name', () => {
    for (const field of ['locationCity', 'locationRegion', 'locationCountry'] as const) {
      expect(issueAt(schema, { ...validShop, [field]: '' }, field), field).toBeDefined();
    }
    expect(issueAt(schema, { ...validShop, locationCountry: 'a'.repeat(57) }, 'locationCountry')).toBeDefined();
  });

  it('accepts the optional banner and logo assets and refuses a look-alike host', () => {
    expect(parsedRecord(schema, { ...validShop, banner: validAsset, logo: validAsset })).toEqual({
      ...validShop,
      banner: validAsset,
      logo: validAsset,
    });
    expect(
      issuesOf(schema, {
        ...validShop,
        banner: { ...validAsset, url: 'https://res.cloudinary.com.evil.example/image/upload/banner' },
      }).some((issue) => issue.path.join('.') === 'banner.url'),
    ).toBe(true);
  });

  it('accepts no owner, shop id or Connect capability from the client', () => {
    // Ownership comes from the session and the capability flags are written only by the Stripe
    // webhook, so every one of these keys is an unrecognized-key error rather than a stripped field.
    for (const key of [
      'shopId',
      'ownerId',
      'stripeAccountId',
      'stripeChargesEnabled',
      'stripePayoutsEnabled',
    ]) {
      expect(
        issuesOf(schema, { ...validShop, [key]: 'client-supplied' }).some(
          (issue) => issue.code === 'unrecognized_keys',
        ),
        key,
      ).toBe(true);
    }
  });
});

describe('shippingRateSchema', () => {
  it('accepts a rate without an id and one that updates an existing rate', () => {
    expect(shippingRateSchema.parse(validShippingRate)).toEqual(validShippingRate);
    expect(shippingRateSchema.parse({ ...validShippingRate, id: 'rate-1' })).toEqual({
      ...validShippingRate,
      id: 'rate-1',
    });
  });

  it.each([...SHIPPING_SPEEDS])('accepts the %s speed', (speed) => {
    expect(shippingRateSchema.parse({ ...validShippingRate, speed }).speed).toBe(speed);
  });

  it.each(['OVERNIGHT', 'standard', 'PRIORITY_MAIL', ''])('rejects the speed %j', (speed) => {
    expect(issueAt(shippingRateSchema, { ...validShippingRate, speed }, 'speed')).toBeDefined();
  });

  it('bounds the rate name between two and sixty characters', () => {
    expect(issueAt(shippingRateSchema, { ...validShippingRate, name: 'A' }, 'name')).toBeDefined();
    expect(shippingRateSchema.parse({ ...validShippingRate, name: 'a'.repeat(60) }).name).toHaveLength(60);
    expect(issueAt(shippingRateSchema, { ...validShippingRate, name: 'a'.repeat(61) }, 'name')).toBeDefined();
  });

  it('coerces the delivery window the form submits as text', () => {
    expect(shippingRateSchema.parse({ ...validShippingRate, minDays: '2', maxDays: '5' })).toEqual(
      validShippingRate,
    );
  });

  it('accepts a window whose minimum equals its maximum', () => {
    expect(shippingRateSchema.parse({ ...validShippingRate, minDays: 3, maxDays: 3 })).toEqual({
      ...validShippingRate,
      minDays: 3,
      maxDays: 3,
    });
  });

  it('reports an inverted window on maxDays, the field the seller corrects', () => {
    const input = { ...validShippingRate, minDays: 6, maxDays: 5 };

    expect(messageAt(shippingRateSchema, input, 'maxDays')).toBe(
      'Maximum days must be at least the minimum days',
    );
  });

  it('bounds each end of the window between zero and 365 whole days', () => {
    expect(issueAt(shippingRateSchema, { ...validShippingRate, minDays: -1 }, 'minDays')).toBeDefined();
    expect(issueAt(shippingRateSchema, { ...validShippingRate, maxDays: 366 }, 'maxDays')).toBeDefined();
    expect(issueAt(shippingRateSchema, { ...validShippingRate, minDays: 1.5 }, 'minDays')).toBeDefined();
    expect(
      shippingRateSchema.parse({ ...validShippingRate, minDays: '0', maxDays: '0' }).maxDays,
    ).toBe(0);
  });

  it('shares the price floor and the dollar-string conversion of a product price', () => {
    expect(shippingRateSchema.parse({ ...validShippingRate, priceCents: '5.99' }).priceCents).toBe(599);
    expect(messageAt(shippingRateSchema, { ...validShippingRate, priceCents: '0.99' }, 'priceCents')).toBe(
      'Price must be at least $1.00',
    );
    expect(issueAt(shippingRateSchema, { ...validShippingRate, priceCents: 'free' }, 'priceCents')).toBeDefined();
  });

  it('rejects an unknown key', () => {
    expect(
      issuesOf(shippingRateSchema, { ...validShippingRate, shopId: 'shop-1' }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

describe('archiveShippingRateSchema', () => {
  it('accepts the id of the rate to retire', () => {
    expect(archiveShippingRateSchema.parse({ id: 'rate-1' })).toEqual({ id: 'rate-1' });
  });

  it('requires a non-empty id and rejects an unknown key', () => {
    expect(issueAt(archiveShippingRateSchema, { id: '' }, 'id')).toBeDefined();
    expect(issueAt(archiveShippingRateSchema, {}, 'id')).toBeDefined();
    expect(
      issuesOf(archiveShippingRateSchema, { id: 'rate-1', isActive: false }).some(
        (issue) => issue.code === 'unrecognized_keys',
      ),
    ).toBe(true);
  });
});

// src/lib/validations/search.ts
describe('searchParamsSchema', () => {
  it('resolves an empty query to the default sort and the first page', () => {
    expect(searchParamsSchema.parse({})).toEqual({ sort: 'newest', page: 1 });
  });

  it('maps every filter onto the typed query and the price bounds onto cents', () => {
    expect(
      searchParamsSchema.parse({
        q: '  stoneware mug  ',
        category: 'ceramics',
        minPrice: '10',
        maxPrice: '99.99',
        minRating: '4',
        shippingSpeed: SHIPPING_SPEEDS[1],
        location: '  Portland  ',
        sort: 'price_asc',
        page: '3',
      }),
    ).toEqual({
      q: 'stoneware mug',
      category: 'ceramics',
      minPriceCents: 1000,
      maxPriceCents: 9999,
      minRating: 4,
      shippingSpeed: SHIPPING_SPEEDS[1],
      location: 'Portland',
      sort: 'price_asc',
      page: 3,
    });
  });

  it.each([...SEARCH_SORTS])('accepts the %s sort order', (sort) => {
    expect(searchParamsSchema.parse({ sort }).sort).toBe(sort);
  });

  it('falls back to the default sort and first page for an unparseable value', () => {
    expect(searchParamsSchema.parse({ sort: 'cheapest' })).toEqual({ sort: 'newest', page: 1 });
    expect(searchParamsSchema.parse({ page: '0' })).toEqual({ sort: 'newest', page: 1 });
    expect(searchParamsSchema.parse({ page: 'last' })).toEqual({ sort: 'newest', page: 1 });
  });

  it('keeps a deep page number up to the bound and degrades one past it to the first page', () => {
    expect(searchParamsSchema.parse({ page: '999' }).page).toBe(999);
    expect(searchParamsSchema.parse({ page: String(MAX_SEARCH_PAGE) }).page).toBe(MAX_SEARCH_PAGE);
    expect(searchParamsSchema.parse({ page: String(MAX_SEARCH_PAGE + 1) })).toEqual({
      sort: 'newest',
      page: 1,
    });
  });

  it.each([
    ['a word', 'twelve dollars'],
    ['a negative amount', '-5'],
    ['a comma decimal', '12,50'],
    ['more than two decimals', '12.345'],
  ])('degrades the unparseable price %s to absent instead of failing the request', (_label, price) => {
    expect(searchParamsSchema.parse({ minPrice: price, maxPrice: price })).toEqual({
      sort: 'newest',
      page: 1,
    });
  });

  it('accepts a zero minimum price, because the floor is a catalogue rule not a filter rule', () => {
    expect(searchParamsSchema.parse({ minPrice: '0', maxPrice: '0' }).minPriceCents).toBe(0);
  });

  it('drops a blank or malformed filter rather than erroring the search page', () => {
    expect(searchParamsSchema.parse({ q: '', category: '', location: '' })).toEqual({
      sort: 'newest',
      page: 1,
    });
    expect(searchParamsSchema.parse({ category: 'Bad Slug' })).toEqual({ sort: 'newest', page: 1 });
  });

  it('drops a rating outside the one-to-five star scale and keeps one inside it', () => {
    expect(searchParamsSchema.parse({ minRating: '0' })).toEqual({ sort: 'newest', page: 1 });
    expect(searchParamsSchema.parse({ minRating: '6' })).toEqual({ sort: 'newest', page: 1 });
    expect(searchParamsSchema.parse({ minRating: '5' }).minRating).toBe(5);
    expect(searchParamsSchema.parse({ minRating: '1' }).minRating).toBe(1);
  });

  it('drops a shipping speed outside the three the catalogue offers', () => {
    expect(searchParamsSchema.parse({ shippingSpeed: 'OVERNIGHT' })).toEqual({
      sort: 'newest',
      page: 1,
    });
  });
});

describe('parseSearchParams', () => {
  it('returns the defaults for a query string with no parameters', () => {
    expect(parseSearchParams({})).toEqual({ sort: 'newest', page: 1 });
  });

  it('picks the known query keys and drops the rest of the URL', () => {
    expect(
      parseSearchParams({ q: 'mug', sort: 'price_desc', page: '2', utm_source: 'newsletter' }),
    ).toEqual({ q: 'mug', sort: 'price_desc', page: 2 });
  });

  it('takes the first entry of a repeated parameter', () => {
    expect(parseSearchParams({ q: ['mug', 'bowl'], minRating: ['4', '1'] })).toEqual({
      q: 'mug',
      minRating: 4,
      sort: 'newest',
      page: 1,
    });
  });

  it('skips an absent or blank value so a cleared filter narrows nothing', () => {
    expect(parseSearchParams({ q: '', minPrice: '', location: '' })).toEqual({
      sort: 'newest',
      page: 1,
    });
  });

  it('carries every filter the URL supplies into one typed query', () => {
    expect(
      parseSearchParams({
        q: 'mug',
        category: 'ceramics',
        minPrice: '15.50',
        maxPrice: '40',
        minRating: '3',
        shippingSpeed: SHIPPING_SPEEDS[2],
        location: 'Portland',
        sort: 'rating_desc',
        page: '4',
      }),
    ).toEqual({
      q: 'mug',
      category: 'ceramics',
      minPriceCents: 1550,
      maxPriceCents: 4000,
      minRating: 3,
      shippingSpeed: SHIPPING_SPEEDS[2],
      location: 'Portland',
      sort: 'rating_desc',
      page: 4,
    });
  });
});

// src/lib/cart-cookie.ts
describe('guest cart cookie', () => {
  /** One cookie write as the module handed it to `next/headers`. */
  interface CookieWrite {
    name: string;
    value: string;
    options: Record<string, unknown> | undefined;
  }

  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const THIRTY_DAYS_SECONDS = 60 * 60 * 24 * 30;

  let jar: Map<string, string>;
  let writes: CookieWrite[];
  let deletes: string[];

  /** An in-memory stand-in for Next's request cookie store, so no request scope is needed. */
  function inMemoryCookies(): ReturnType<typeof cookies> {
    return {
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) as string } : undefined),
      set: (name: string, value: string, options?: Record<string, unknown>) => {
        jar.set(name, value);
        writes.push({ name, value, options });
      },
      delete: (name: string) => {
        jar.delete(name);
        deletes.push(name);
      },
    } as unknown as ReturnType<typeof cookies>;
  }

  beforeEach(() => {
    jar = new Map();
    writes = [];
    deletes = [];
    vi.mocked(cookies).mockReturnValue(inMemoryCookies());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('readGuestCartId', () => {
    it('returns null when the request carries no cart cookie', () => {
      expect(readGuestCartId()).toBeNull();
    });

    it('returns the stored identifier, trimmed', () => {
      jar.set(CART_COOKIE_NAME, '  cart-123  ');

      expect(readGuestCartId()).toBe('cart-123');
    });

    it('accepts a 36-character UUID and a 64-character value', () => {
      const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

      jar.set(CART_COOKIE_NAME, uuid);
      expect(readGuestCartId()).toBe(uuid);

      jar.set(CART_COOKIE_NAME, 'a'.repeat(64));
      expect(readGuestCartId()).toBe('a'.repeat(64));
    });

    it.each([
      ['an empty value', ''],
      ['a whitespace-only value', '   '],
      ['a 65-character value', 'a'.repeat(65)],
    ])('reads %s as no guest cart', (_label, value) => {
      jar.set(CART_COOKIE_NAME, value);

      expect(readGuestCartId()).toBeNull();
    });

    it('ignores cookies other than the guest cart cookie', () => {
      jar.set(`${CART_COOKIE_NAME}_other`, 'cart-123');

      expect(readGuestCartId()).toBeNull();
    });
  });

  describe('writeGuestCartId', () => {
    it('writes the identifier with the documented attributes', () => {
      writeGuestCartId('cart-123');

      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ name: CART_COOKIE_NAME, value: 'cart-123' });
      expect(writes[0]?.options).toEqual({
        httpOnly: true,
        sameSite: 'lax',
        secure: env.NODE_ENV === 'production',
        path: '/',
        maxAge: THIRTY_DAYS_SECONDS,
      });
      expect(jar.get(CART_COOKIE_NAME)).toBe('cart-123');
    });

    it.each(['', '   '])('refuses the blank identifier %j without writing', (blank) => {
      expect(() => writeGuestCartId(blank)).toThrow('Cart id must be a non-empty string');
      expect(writes).toHaveLength(0);
      expect(jar.has(CART_COOKIE_NAME)).toBe(false);
    });

    it('marks the cookie secure when the environment is production', async () => {
      vi.resetModules();
      vi.stubEnv('NODE_ENV', 'production');
      try {
        const production = await import('@/lib/cart-cookie');
        const productionHeaders = await import('next/headers');
        vi.mocked(productionHeaders.cookies).mockReturnValue(inMemoryCookies());

        production.writeGuestCartId('cart-prod');

        expect(writes).toHaveLength(1);
        expect(writes[0]?.options?.secure).toBe(true);
      } finally {
        vi.resetModules();
      }
    });
  });

  describe('clearGuestCartId', () => {
    it('deletes the guest cart cookie', () => {
      jar.set(CART_COOKIE_NAME, 'cart-123');

      clearGuestCartId();

      expect(jar.has(CART_COOKIE_NAME)).toBe(false);
      expect(deletes).toEqual([CART_COOKIE_NAME]);
    });

    it('deletes without throwing when the request carries no cookie', () => {
      expect(() => clearGuestCartId()).not.toThrow();
      expect(deletes).toEqual([CART_COOKIE_NAME]);
    });
  });

  describe('getOrCreateGuestCartId', () => {
    it('returns the existing identifier without writing a cookie', () => {
      jar.set(CART_COOKIE_NAME, '  cart-123  ');

      expect(getOrCreateGuestCartId()).toBe('cart-123');
      expect(writes).toHaveLength(0);
    });

    it('mints a UUID and writes it when the request carries no usable id', () => {
      const created = getOrCreateGuestCartId();

      expect(created).toMatch(UUID_V4);
      expect(jar.get(CART_COOKIE_NAME)).toBe(created);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ name: CART_COOKIE_NAME, value: created });
    });

    it.each([
      ['an empty cookie', ''],
      ['a blank cookie', '  '],
      ['an over-long cookie', 'a'.repeat(65)],
    ])('replaces %s with a freshly minted id', (_label, stale) => {
      jar.set(CART_COOKIE_NAME, stale);

      const created = getOrCreateGuestCartId();

      expect(created).toMatch(UUID_V4);
      expect(created).not.toBe(stale);
      expect(jar.get(CART_COOKIE_NAME)).toBe(created);
    });

    it('reuses the id it minted on the next call', () => {
      const first = getOrCreateGuestCartId();
      const second = getOrCreateGuestCartId();

      expect(second).toBe(first);
      expect(writes).toHaveLength(1);
    });

    it('mints a distinct id for a request that carries none', () => {
      const first = getOrCreateGuestCartId();
      jar.clear();
      const second = getOrCreateGuestCartId();

      expect(second).not.toBe(first);
    });
  });
});

// src/lib/env.ts
describe('src/lib/env', () => {
  /**
   * Imports `@/lib/env` with `overrides` applied to `process.env`, then restores
   * the environment exactly as it was. The module parses the environment at import
   * time, so every case needs a fresh module instance: `vi.resetModules()` clears
   * the registry and the dynamic import re-executes the parse.
   */
  async function importEnv(
    overrides: Record<string, string | undefined> = {},
  ): Promise<typeof import('@/lib/env')> {
    const saved = new Map<string, string | undefined>();
    for (const [name, value] of Object.entries(overrides)) {
      saved.set(name, process.env[name]);
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }

    vi.resetModules();
    try {
      return await import('@/lib/env');
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
      vi.resetModules();
    }
  }

  /** Awaits `promise` and returns the error it rejects with, or undefined when it resolved. */
  async function errorFrom(promise: Promise<unknown>): Promise<Error | undefined> {
    try {
      await promise;
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
    return undefined;
  }

  const REQUIRED_VARIABLES = [
    'DATABASE_URL',
    'NEXTAUTH_SECRET',
    'NEXTAUTH_URL',
    'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET',
  ];

  const SECRET_VARIABLES = [
    'NEXTAUTH_SECRET',
    'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET',
  ];

  describe('env parsing', () => {
    it('exposes every documented variable and nothing else from process.env', async () => {
      // ADMIN_EMAIL and ADMIN_PASSWORD are optional, so zod emits those two keys
      // only when the environment supplies them: setting the pair here is what
      // lets this case observe all thirteen documented variables at once.
      const { env } = await importEnv({
        ADMIN_EMAIL: 'owner@example.com',
        ADMIN_PASSWORD: 'placeholder-admin-passphrase',
      });

      expect(Object.keys(env).sort()).toEqual(
        [
          'NODE_ENV',
          'DATABASE_URL',
          'TEST_DATABASE_URL',
          'NEXTAUTH_SECRET',
          'NEXTAUTH_URL',
          'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
          'STRIPE_SECRET_KEY',
          'STRIPE_WEBHOOK_SECRET',
          'CLOUDINARY_CLOUD_NAME',
          'CLOUDINARY_API_KEY',
          'CLOUDINARY_API_SECRET',
          'ADMIN_EMAIL',
          'ADMIN_PASSWORD',
        ].sort(),
      );
    });

    it('returns a parsed snapshot rather than the live process environment', async () => {
      const { env } = await importEnv();

      expect(env).not.toBe(process.env);
      expect(env).not.toHaveProperty('PATH');
      expect(env.DATABASE_URL).toBe(process.env.DATABASE_URL);
      expect(env.STRIPE_WEBHOOK_SECRET).toBe(process.env.STRIPE_WEBHOOK_SECRET);
    });

    it.each(['development', 'test', 'production'])('accepts NODE_ENV=%s', async (nodeEnv) => {
      const { env } = await importEnv({ NODE_ENV: nodeEnv });

      expect(env.NODE_ENV).toBe(nodeEnv);
    });

    it('defaults NODE_ENV to development when the variable is absent', async () => {
      const { env } = await importEnv({ NODE_ENV: undefined });

      expect(env.NODE_ENV).toBe('development');
    });

    it('keeps a supplied ADMIN_EMAIL trimmed and an ADMIN_PASSWORD verbatim', async () => {
      const { env } = await importEnv({
        ADMIN_EMAIL: '  owner@example.com  ',
        ADMIN_PASSWORD: 'placeholder-admin-passphrase',
      });

      expect(env.ADMIN_EMAIL).toBe('owner@example.com');
      expect(env.ADMIN_PASSWORD).toBe('placeholder-admin-passphrase');
    });

    it('reads an absent ADMIN_EMAIL and ADMIN_PASSWORD as unset', async () => {
      const { env } = await importEnv({ ADMIN_EMAIL: undefined, ADMIN_PASSWORD: undefined });

      expect(env.ADMIN_EMAIL).toBeUndefined();
      expect(env.ADMIN_PASSWORD).toBeUndefined();
    });

    it('reads a blank or whitespace-only ADMIN_EMAIL and ADMIN_PASSWORD as unset', async () => {
      const { env } = await importEnv({ ADMIN_EMAIL: '', ADMIN_PASSWORD: '   ' });

      expect(env.ADMIN_EMAIL).toBeUndefined();
      expect(env.ADMIN_PASSWORD).toBeUndefined();
    });

    it('reads an absent TEST_DATABASE_URL as unset', async () => {
      const { env } = await importEnv({ TEST_DATABASE_URL: undefined });

      expect(env.TEST_DATABASE_URL).toBeUndefined();
    });

    it.each(['', '   '])('reads a blank TEST_DATABASE_URL (%j) as unset', async (value) => {
      const { env } = await importEnv({ TEST_DATABASE_URL: value });

      expect(env.TEST_DATABASE_URL).toBeUndefined();
    });
  });

  describe('DATABASE_URL validation', () => {
    it.each([
      ['postgres://', 'postgres://local:placeholder@localhost:5432/shop'],
      ['postgresql://', 'postgresql://local:placeholder@localhost:5432/shop?schema=public&connection_limit=1'],
    ])('accepts a %s URL naming a database', async (_scheme, url) => {
      const { env } = await importEnv({ DATABASE_URL: url });

      expect(env.DATABASE_URL).toBe(url);
    });

    it('rejects an empty DATABASE_URL as empty', async () => {
      const error = await errorFrom(importEnv({ DATABASE_URL: '' }));

      expect(error?.message).toContain('DATABASE_URL: must not be empty');
    });

    it.each([
      ['not a URL at all', 'this-is-not-a-url'],
      ['another database protocol', 'mysql://localhost/shop'],
      ['a postgres URL with no database in the path', 'postgresql://localhost:5432'],
      ['a postgres URL whose path is only a slash', 'postgresql://user:pw@localhost:5433/'],
      ['an http URL', 'https://localhost:5432/shop'],
    ])('rejects DATABASE_URL when it is %s', async (_label, url) => {
      const error = await errorFrom(importEnv({ DATABASE_URL: url }));

      expect(error?.message).toContain('Invalid environment configuration');
      expect(error?.message).toContain(
        'DATABASE_URL: must be a postgres:// or postgresql:// URL naming a database',
      );
    });

    it('validates TEST_DATABASE_URL with the same rule', async () => {
      const error = await errorFrom(importEnv({ TEST_DATABASE_URL: 'sqlite://localhost/shop' }));

      expect(error?.message).toContain(
        'TEST_DATABASE_URL: must be a postgres:// or postgresql:// URL naming a database',
      );
    });

    it('rejects a TEST_DATABASE_URL whose path is only a slash', async () => {
      const error = await errorFrom(
        importEnv({ TEST_DATABASE_URL: 'postgresql://user:pw@localhost:5433/' }),
      );

      expect(error?.message).toContain(
        'TEST_DATABASE_URL: must be a postgres:// or postgresql:// URL naming a database',
      );
    });
  });

  describe('invalid environment configuration', () => {
    it.each(REQUIRED_VARIABLES)('rejects a missing %s and names the variable', async (name) => {
      const error = await errorFrom(importEnv({ [name]: undefined }));

      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toContain('Invalid environment configuration');
      expect(error?.message).toContain(`${name}:`);
    });

    it.each(SECRET_VARIABLES)('rejects an empty %s', async (name) => {
      const error = await errorFrom(importEnv({ [name]: '' }));

      expect(error?.message).toContain(`${name}: must not be empty`);
    });

    it.each(SECRET_VARIABLES)('rejects a whitespace-only %s', async (name) => {
      const error = await errorFrom(importEnv({ [name]: '   ' }));

      expect(error?.message).toContain(`${name}: must not be empty`);
    });

    it('rejects a NEXTAUTH_URL that is not a URL', async () => {
      const error = await errorFrom(importEnv({ NEXTAUTH_URL: 'not-a-url' }));

      expect(error?.message).toContain('NEXTAUTH_URL:');
    });

    it.each([
      ['a scheme-less host and port', 'localhost:3000'],
      ['a non-http scheme', 'ftp://example.com'],
      ['a javascript: URL', 'javascript:alert(1)'],
    ])('rejects NEXTAUTH_URL when it is %s', async (_label, url) => {
      const error = await errorFrom(importEnv({ NEXTAUTH_URL: url }));

      expect(error?.message).toContain('NEXTAUTH_URL:');
      expect(error?.message).toContain('must be an http:// or https:// URL with a host');
      // The failing value is never echoed into the message, which reaches logs.
      expect(error?.message).not.toContain(url);
    });

    it.each([
      ['a local http URL', 'http://localhost:3000'],
      ['a production https URL', 'https://marketplace.example.com'],
    ])('accepts %s as NEXTAUTH_URL', async (_label, url) => {
      const { env } = await importEnv({ NEXTAUTH_URL: url });

      expect(env.NEXTAUTH_URL).toBe(url);
    });

    it('rejects a malformed ADMIN_EMAIL', async () => {
      const error = await errorFrom(importEnv({ ADMIN_EMAIL: 'not-an-email' }));

      expect(error?.message).toContain('ADMIN_EMAIL:');
    });

    it('rejects an unknown NODE_ENV and states the accepted values', async () => {
      const error = await errorFrom(importEnv({ NODE_ENV: 'staging' }));

      expect(error?.message).toContain('NODE_ENV: must be one of development, test, production');
      // The failing value is never echoed into the message, which reaches logs.
      expect(error?.message).not.toContain('staging');
    });

    it('reports every invalid variable in one message', async () => {
      const error = await errorFrom(
        importEnv({ NEXTAUTH_URL: 'not-a-url', STRIPE_SECRET_KEY: '', CLOUDINARY_API_KEY: '' }),
      );

      expect(error?.message).toContain('NEXTAUTH_URL:');
      expect(error?.message).toContain('STRIPE_SECRET_KEY: must not be empty');
      expect(error?.message).toContain('CLOUDINARY_API_KEY: must not be empty');
      // Issues are joined with a separator so each variable can be read on its own.
      expect(error?.message).toContain('; ');
    });

    it('names the offending variable without echoing the connection string that failed', async () => {
      const secret = 'value-never-to-be-logged';
      const error = await errorFrom(importEnv({ DATABASE_URL: `mysql://localhost/${secret}` }));

      expect(error?.message).toContain('DATABASE_URL');
      expect(error?.message).not.toContain(secret);
      expect(error?.message).not.toContain('mysql');
    });
  });
});
