import { describe, expect, it } from 'vitest';
import { z } from 'zod';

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
  checkoutSchema,
  confirmPaymentSchema,
  deliverShopOrderSchema,
  openDisputeSchema,
  shipShopOrderSchema,
  shopOrderIdSchema,
} from '@/lib/validations/checkout';
import {
  productFormSchema,
  productIdSchema,
  productImageSchema,
  productStatusSchema,
  productVariantSchema,
  uploadedAssetSchema,
} from '@/lib/validations/product';
import { reviewSchema } from '@/lib/validations/review';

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
  const cardKeys = ['cardNumber', 'card_number', 'cvc', 'cvv', 'expMonth', 'expYear', 'cardholderName'];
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
    [
      'checkoutSchema',
      checkoutSchema,
      {
        checkoutKey: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        shipToName: 'Ada Lovelace',
        shipToLine1: '123 Market Street',
        shipToCity: 'Portland',
        shipToRegion: 'Oregon',
        shipToPostalCode: '97201',
        shipToCountry: 'United States',
        shippingRateByShop: { 'shop-1': 'rate-1' },
      },
    ],
    ['confirmPaymentSchema', confirmPaymentSchema, { orderId: 'order-1' }],
    ['shopOrderIdSchema', shopOrderIdSchema, { shopOrderId: 'shop-order-1' }],
    [
      'shipShopOrderSchema',
      shipShopOrderSchema,
      { shopOrderId: 'shop-order-1', carrier: 'USPS', trackingNumber: '9400111899223197428490' },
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
  ];

  it.each(contracts)('%s accepts its own payload and rejects it with any card-shaped key', (_name, schema, base) => {
    expect(schema.safeParse(base).success).toBe(true);
    for (const key of cardKeys) {
      const issues = issuesOf(schema, { ...base, [key]: cardValue });
      expect(issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
    }
  });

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
    ];

    for (const [name, schema] of objectSchemas) {
      // `productFormSchema` is refined, so its object shape sits behind the effect.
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
