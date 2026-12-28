import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  addToCartSchema,
  removeCartItemSchema,
  setCartItemQuantitySchema,
} from '@/lib/validations/cart';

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
