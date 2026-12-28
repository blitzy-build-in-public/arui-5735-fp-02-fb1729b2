import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CARRIERS } from '@/lib/constants';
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
