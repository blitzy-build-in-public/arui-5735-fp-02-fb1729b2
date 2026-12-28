import type { ProductVariantInput } from '@/lib/validations/product';

/**
 * The variant matrix: turns the option values a seller submits into the
 * canonical key, display label and normalized options each `ProductVariant`
 * row stores.
 *
 * `optionKey` is a repository-wide contract — `name=value` pairs in
 * `optionNames` order, lowercased and joined with `|` — because
 * `ProductVariant(productId, optionKey)` is unique. This module is therefore a
 * pure leaf: it reads no environment, performs no I/O and imports only a type,
 * so `prisma/seed.ts`, the product service and the unit tests all derive the
 * identical string.
 */

/** The option values of one variant: a product's option name mapped to the value chosen for it. */
export type VariantOptionValues = Record<string, string>;

/**
 * The per-variant fields a seller submits. `optionKey` and `label` are derived
 * here and are never accepted from a caller, so no submission can claim a key
 * it does not actually describe.
 */
export type VariantInput = Pick<ProductVariantInput, 'options' | 'priceCents' | 'stock' | 'sku'>;

/** One derived variant in the shape the `ProductVariant` row persists. */
export interface BuiltVariant {
  optionKey: string;
  label: string;
  options: VariantOptionValues;
  priceCents: number;
  stock: number;
  sku: string | null;
}

/**
 * Raised when submitted variants cannot form a valid matrix: a missing or blank
 * option value, a blank or duplicated option name, an option key set that does
 * not match the product's declared names, or two variants claiming the same
 * combination.
 */
export class VariantMatrixError extends Error {
  readonly code: 'INVALID_VARIANTS' = 'INVALID_VARIANTS';

  constructor(message: string) {
    super(message);
    this.name = 'VariantMatrixError';
  }
}

/** The canonical key, buyer-facing label and normalized options of one combination. */
interface VariantCombination {
  optionKey: string;
  label: string;
  options: VariantOptionValues;
}

/**
 * Reads one option value by its declared name. `Object.hasOwn` keeps an
 * inherited member such as `constructor` from being read as a supplied value.
 */
function readOptionValue(options: VariantOptionValues, declaredName: string): string | undefined {
  if (!Object.hasOwn(options, declaredName)) {
    return undefined;
  }
  const value = options[declaredName];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Derives the canonical key, label and normalized options of one combination.
 * Declared option names address the submitted values; only the key is lowered,
 * so the label and the stored options keep the seller's original casing.
 */
function buildCombination(
  optionNames: readonly string[],
  options: VariantOptionValues,
): VariantCombination {
  const keyParts: string[] = [];
  const labelParts: string[] = [];
  const optionEntries: Array<[string, string]> = [];
  const seenNames = new Set<string>();

  for (const declaredName of optionNames) {
    const normalizedName = declaredName.trim().toLowerCase();
    if (normalizedName === '') {
      throw new VariantMatrixError('An option name cannot be blank.');
    }
    // A repeated name would put the same pair into a key twice, so two truly
    // different combinations could serialize to one string.
    if (seenNames.has(normalizedName)) {
      throw new VariantMatrixError(`Duplicate option name "${declaredName.trim()}".`);
    }
    seenNames.add(normalizedName);

    const rawValue = readOptionValue(options, declaredName);
    const value = rawValue === undefined ? '' : rawValue.trim();
    if (value === '') {
      throw new VariantMatrixError(`Missing a value for "${declaredName.trim()}".`);
    }

    keyParts.push(`${normalizedName}=${value.toLowerCase()}`);
    labelParts.push(value);
    optionEntries.push([declaredName, value]);
  }

  return {
    optionKey: keyParts.join('|'),
    label: labelParts.join(' / '),
    // `Object.fromEntries` defines own data properties, so an option literally
    // named `__proto__` lands on the record instead of mutating its prototype.
    options: Object.fromEntries(optionEntries),
  };
}

/**
 * Describes a variant whose option keys are not exactly the product's declared
 * option names, naming the position so a seller can find the offending row.
 */
function describeOptionMismatch(
  position: number,
  suppliedNames: readonly string[],
  optionNames: readonly string[],
): string {
  if (optionNames.length === 0) {
    return `Variant ${position} has options ${suppliedNames.join(', ')} but this product declares no options.`;
  }
  if (suppliedNames.length === 0) {
    return `Variant ${position} supplies no options but this product's options are ${optionNames.join(', ')}.`;
  }
  return `Variant ${position} has options ${suppliedNames.join(', ')} but this product's options are ${optionNames.join(', ')}.`;
}

/**
 * Serializes one option combination into the canonical
 * `name=value|name=value` key, honouring the declared `optionNames` order over
 * the object's own key order.
 */
export function canonicalOptionKey(
  optionNames: readonly string[],
  options: VariantOptionValues,
): string {
  return buildCombination(optionNames, options).optionKey;
}

/**
 * Derives every submitted variant's canonical key, label and normalized options
 * in submission order, rejecting an empty matrix, a key set that does not match
 * the declared option names, and two variants that collapse onto one key.
 */
export function buildVariants(
  optionNames: readonly string[],
  variantInputs: readonly VariantInput[],
): BuiltVariant[] {
  if (variantInputs.length === 0) {
    throw new VariantMatrixError('A product needs at least one variant.');
  }

  const declaredNames = new Set(optionNames);
  const builtKeys = new Set<string>();
  const built: BuiltVariant[] = [];

  for (const [index, input] of variantInputs.entries()) {
    const suppliedNames = Object.keys(input.options);
    const suppliesDeclaredNames =
      suppliedNames.length === declaredNames.size &&
      suppliedNames.every((name) => declaredNames.has(name));
    if (!suppliesDeclaredNames) {
      throw new VariantMatrixError(
        describeOptionMismatch(index + 1, suppliedNames, optionNames),
      );
    }

    const combination = buildCombination(optionNames, input.options);
    // The key is lowercased, so `{ size: 'M' }` and `{ size: 'm' }` collide here:
    // this is the readable failure ahead of the unique index backstop.
    if (builtKeys.has(combination.optionKey)) {
      throw new VariantMatrixError(`Two variants share the options ${combination.optionKey}.`);
    }
    builtKeys.add(combination.optionKey);

    const trimmedSku = typeof input.sku === 'string' ? input.sku.trim() : '';
    built.push({
      optionKey: combination.optionKey,
      label: combination.label,
      options: combination.options,
      // Cents pass through untouched: the pricing module is the only place money is computed.
      priceCents: input.priceCents,
      stock: input.stock,
      sku: trimmedSku === '' ? null : trimmedSku,
    });
  }

  return built;
}
