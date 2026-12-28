// Vitest's globals are enabled in `vitest.config.ts`, but tsconfig.json declares
// no `vitest/globals` types, so an unimported `describe` fails `tsc --noEmit`.
// The explicit import keeps the suite type-checked, as every suite here does.
import { describe, expect, it } from 'vitest';

import type { ProductVariantInput } from '@/lib/validations/product';
import {
  buildVariants,
  canonicalOptionKey,
  VariantMatrixError,
  type BuiltVariant,
} from '@/server/products/variants';

/**
 * Reads a built variant by position without an unchecked index access, failing
 * loudly when the array is shorter than the assertion expects.
 */
function variantAt(built: readonly BuiltVariant[], index: number): BuiltVariant {
  const variant = built[index];
  if (variant === undefined) {
    throw new Error(`expected the built variants to contain index ${index}`);
  }
  return variant;
}

/**
 * Returns the `VariantMatrixError` the call throws, rethrowing any other error
 * so a wrong failure type cannot pass as an expected refusal.
 */
function catchVariantError(fn: () => unknown): VariantMatrixError {
  try {
    fn();
  } catch (error) {
    if (error instanceof VariantMatrixError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected the call to throw VariantMatrixError, but it returned normally');
}

/** Builds one variant input typed as the validated contract `buildVariants` consumes. */
function variantOf(
  options: Record<string, string>,
  fields: { priceCents?: number; stock?: number; sku?: string } = {},
): ProductVariantInput {
  const input: ProductVariantInput = {
    options,
    priceCents: fields.priceCents ?? 2500,
    stock: fields.stock ?? 1,
  };
  return fields.sku === undefined ? input : { ...input, sku: fields.sku };
}

describe('canonicalOptionKey', () => {
  it('serializes the documented combination as lowercased name=value pairs joined with "|"', () => {
    expect(canonicalOptionKey(['size', 'color'], { size: 'M', color: 'Blue' })).toBe(
      'size=m|color=blue',
    );
  });

  it('orders the pairs by optionNames rather than by the submitted object keys', () => {
    expect(canonicalOptionKey(['color', 'size'], { size: 'M', color: 'Blue' })).toBe(
      'color=blue|size=m',
    );
  });

  it('yields the same key whichever order the option values arrive in', () => {
    const declared = ['size', 'color'];
    const sizeFirst = canonicalOptionKey(declared, { size: 'M', color: 'Blue' });
    const colorFirst = canonicalOptionKey(declared, { color: 'Blue', size: 'M' });

    expect(colorFirst).toBe(sizeFirst);
    expect(sizeFirst).toBe('size=m|color=blue');
  });

  it('lowercases option names as well as option values', () => {
    expect(canonicalOptionKey(['Size', 'Color'], { Size: 'XL', Color: 'RED' })).toBe(
      'size=xl|color=red',
    );
  });

  it('trims surrounding whitespace from option names and option values', () => {
    expect(canonicalOptionKey([' size ', 'color'], { ' size ': '  Blue ', color: ' M ' })).toBe(
      'size=blue|color=m',
    );
  });

  it('emits a bare pair with no separator for a single option', () => {
    expect(canonicalOptionKey(['size'], { size: 'm' })).toBe('size=m');
  });

  it('gives each distinct combination its own key and the same key on a repeated derivation', () => {
    const declared = ['size', 'color'];
    const sizes = ['S', 'M', 'L'];
    const colors = ['Red', 'Blue'];
    const keys = sizes.flatMap((size) =>
      colors.map((color) => canonicalOptionKey(declared, { size, color })),
    );

    expect(keys).toEqual([
      'size=s|color=red',
      'size=s|color=blue',
      'size=m|color=red',
      'size=m|color=blue',
      'size=l|color=red',
      'size=l|color=blue',
    ]);
    // Distinct keys are what the unique (productId, optionKey) index relies on.
    expect(new Set(keys).size).toBe(sizes.length * colors.length);
    // The key is a pure function of the combination, so re-deriving it repeats it exactly.
    expect(canonicalOptionKey(declared, { size: 'M', color: 'Blue' })).toBe(
      canonicalOptionKey(declared, { size: 'M', color: 'Blue' }),
    );
    expect(canonicalOptionKey(declared, { size: 'M', color: 'Blue' })).toBe('size=m|color=blue');
  });

  const invalidCombinations: Array<{
    description: string;
    optionNames: string[];
    options: Record<string, string>;
    message: string;
  }> = [
    {
      description: 'a blank option name',
      optionNames: ['  '],
      options: { '  ': 'M' },
      message: 'An option name cannot be blank.',
    },
    {
      description: 'an option name declared twice',
      optionNames: ['size', 'Size'],
      options: { size: 'M', Size: 'L' },
      message: 'Duplicate option name "Size".',
    },
    {
      description: 'an option value the submission omits',
      optionNames: ['size'],
      options: {},
      message: 'Missing a value for "size".',
    },
    {
      description: 'an option value that is only whitespace',
      optionNames: ['size'],
      options: { size: '   ' },
      message: 'Missing a value for "size".',
    },
    {
      description: 'a value supplied under a differently-cased option name',
      optionNames: ['Size'],
      options: { size: 'XL' },
      message: 'Missing a value for "Size".',
    },
    {
      description: 'a name that exists only on Object.prototype',
      optionNames: ['constructor'],
      options: {},
      message: 'Missing a value for "constructor".',
    },
  ];

  it.each(invalidCombinations)('raises VariantMatrixError for $description', (testCase) => {
    const { optionNames, options, message } = testCase;

    expect(() => canonicalOptionKey(optionNames, options)).toThrow(VariantMatrixError);
    const error = catchVariantError(() => canonicalOptionKey(optionNames, options));
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('VariantMatrixError');
    expect(error.code).toBe('INVALID_VARIANTS');
    expect(error.message).toBe(message);
  });
});

describe('buildVariants', () => {
  it('derives the canonical key, label and options of each submitted variant in input order', () => {
    const optionNames = ['size', 'color'];
    const mediumBlue = variantOf(
      { size: 'M', color: 'Blue' },
      { priceCents: 2500, stock: 3, sku: 'MUG-M-BLU' },
    );
    const largeBlue = variantOf({ size: 'L', color: 'Blue' }, { priceCents: 2700, stock: 0 });

    const built = buildVariants(optionNames, [mediumBlue, largeBlue]);

    expect(built).toHaveLength(2);
    const first = variantAt(built, 0);
    expect(first).toEqual({
      optionKey: 'size=m|color=blue',
      label: 'M / Blue',
      options: { size: 'M', color: 'Blue' },
      priceCents: 2500,
      stock: 3,
      sku: 'MUG-M-BLU',
    });
    expect(first.optionKey).toBe(canonicalOptionKey(optionNames, mediumBlue.options));

    const second = variantAt(built, 1);
    expect(second.optionKey).toBe(canonicalOptionKey(optionNames, largeBlue.options));
    expect(second.optionKey).toBe('size=l|color=blue');
    expect(second.label).toBe('L / Blue');
    expect(second.options).toEqual({ size: 'L', color: 'Blue' });
    // Cents and stock pass through untouched, and a sold-out `stock: 0` is a value, not an absence.
    expect(second.priceCents).toBe(2700);
    expect(second.stock).toBe(0);
    // `BuiltVariant.sku` is `string | null`: an omitted sku is stored as null, never undefined or ''.
    expect(second.sku).toBeNull();
  });

  it('lowercases only the key while the label and stored options keep the submitted casing', () => {
    const built = buildVariants(
      ['Size', 'Color'],
      [variantOf({ Color: 'RED', Size: 'XL' }, { sku: '  TEE-XL-RED  ' })],
    );

    const variant = variantAt(built, 0);
    expect(variant.optionKey).toBe('size=xl|color=red');
    expect(variant.label).toBe('XL / RED');
    expect(variant.options).toEqual({ Size: 'XL', Color: 'RED' });
    expect(variant.sku).toBe('TEE-XL-RED');
  });

  it('trims each option value before storing it, labelling it and building the key', () => {
    const built = buildVariants(['size', 'color'], [variantOf({ size: ' M ', color: '  Blue  ' })]);

    const variant = variantAt(built, 0);
    expect(variant.optionKey).toBe('size=m|color=blue');
    expect(variant.label).toBe('M / Blue');
    expect(variant.options).toEqual({ size: 'M', color: 'Blue' });
  });

  it('derives one distinct key per combination, in the order the variants were submitted', () => {
    const built = buildVariants(
      ['size', 'color'],
      [
        variantOf({ size: 'S', color: 'Red' }),
        variantOf({ size: 'S', color: 'Blue' }),
        variantOf({ size: 'M', color: 'Blue' }),
      ],
    );

    expect(built.map((variant) => variant.optionKey)).toEqual([
      'size=s|color=red',
      'size=s|color=blue',
      'size=m|color=blue',
    ]);
    expect(new Set(built.map((variant) => variant.optionKey)).size).toBe(built.length);
  });

  const mismatchedOptionSets: Array<{
    description: string;
    options: Record<string, string>;
    message: string;
  }> = [
    {
      description: 'missing a declared option',
      options: { size: 'M' },
      message: "Variant 1 has options size but this product's options are size, color.",
    },
    {
      description: 'carrying an undeclared option',
      options: { size: 'M', color: 'Blue', material: 'clay' },
      message:
        "Variant 1 has options size, color, material but this product's options are size, color.",
    },
    {
      description: 'carrying no options at all',
      options: {},
      message: "Variant 1 supplies no options but this product's options are size, color.",
    },
  ];

  it.each(mismatchedOptionSets)('refuses a variant $description', (testCase) => {
    const { options, message } = testCase;

    expect(() => buildVariants(['size', 'color'], [variantOf(options)])).toThrow(VariantMatrixError);
    const error = catchVariantError(() => buildVariants(['size', 'color'], [variantOf(options)]));
    expect(error.code).toBe('INVALID_VARIANTS');
    expect(error.message).toBe(message);
  });

  it('names the position of the variant whose option set does not match', () => {
    const error = catchVariantError(() =>
      buildVariants(['size'], [variantOf({ size: 'S' }), variantOf({ size: 'M', color: 'Blue' })]),
    );

    expect(error.message).toBe(
      "Variant 2 has options size, color but this product's options are size.",
    );
  });

  it('refuses two variants sharing one combination, which collapse onto one option key', () => {
    const declared = ['size', 'color'];
    const combination = { size: 'M', color: 'Blue' };
    expect(canonicalOptionKey(declared, combination)).toBe(
      canonicalOptionKey(declared, { ...combination }),
    );

    const inputs = [variantOf(combination), variantOf({ ...combination })];
    expect(() => buildVariants(declared, inputs)).toThrow(VariantMatrixError);
    const error = catchVariantError(() => buildVariants(declared, inputs));
    expect(error.message).toBe('Two variants share the options size=m|color=blue.');
  });

  it('refuses two variants whose option values differ only by case', () => {
    expect(() =>
      buildVariants(['size'], [variantOf({ size: 'M' }), variantOf({ size: 'm' })]),
    ).toThrow(VariantMatrixError);
  });

  it('refuses an empty variant list', () => {
    expect(() => buildVariants(['size'], [])).toThrow(VariantMatrixError);
    const error = catchVariantError(() => buildVariants(['size'], []));
    expect(error.code).toBe('INVALID_VARIANTS');
    expect(error.message).toBe('A product needs at least one variant.');
  });

  it('accepts one option-less variant when the product declares no options', () => {
    const built = buildVariants([], [variantOf({})]);

    expect(built).toEqual([
      { optionKey: '', label: '', options: {}, priceCents: 2500, stock: 1, sku: null },
    ]);
  });

  it('refuses any option when the product declares no options', () => {
    expect(() => buildVariants([], [variantOf({ size: 'M' })])).toThrow(VariantMatrixError);
    const error = catchVariantError(() => buildVariants([], [variantOf({ size: 'M' })]));
    expect(error.message).toBe('Variant 1 has options size but this product declares no options.');
  });

  const skuCases: Array<{ description: string; sku?: string; expected: string | null }> = [
    { description: 'an omitted sku', expected: null },
    { description: 'a whitespace-only sku', sku: '   ', expected: null },
    { description: 'a sku padded with whitespace', sku: '  MUG-M-BLU  ', expected: 'MUG-M-BLU' },
  ];

  it.each(skuCases)('stores $description as $expected', (testCase) => {
    const { sku, expected } = testCase;
    const input: ProductVariantInput = {
      options: { size: 'M' },
      priceCents: 2500,
      stock: 1,
      ...(sku === undefined ? {} : { sku }),
    };

    const variant = variantAt(buildVariants(['size'], [input]), 0);
    expect(variant.sku).toBe(expected);
  });

  it('leaves its variant inputs and their option maps untouched', () => {
    const options = { size: ' M ', color: ' Blue ' };
    const inputs = [variantOf(options, { priceCents: 2500, stock: 3, sku: ' MUG-M-BLU ' })];
    const snapshot = structuredClone(inputs);

    const built = buildVariants(['size', 'color'], inputs);

    expect(inputs).toEqual(snapshot);
    expect(options).toEqual({ size: ' M ', color: ' Blue ' });
    const variant = variantAt(built, 0);
    expect(variant.options).not.toBe(options);
    expect(variant.options).toEqual({ size: 'M', color: 'Blue' });
    expect(variant.optionKey).toBe('size=m|color=blue');
  });
});

