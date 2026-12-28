'use client';

import { Label } from '@/components/ui/label';
import { cn } from '@/lib/cn';
import { formatCents } from '@/lib/money';

export type VariantSelectorProps = {
  variants: { id: string; label: string; priceCents: number; stock: number }[];
  value?: string;
  onChange: (variantId: string) => void;
  name?: string;
  label?: string;
  className?: string;
};

/**
 * Renders a product's variants as a controlled native radio group: the `fieldset`/`legend` names
 * the group, each radio is visually hidden behind its `Label` tile, and the shared `name` gives
 * arrow-key selection for free. An out-of-stock variant is disabled and labelled `Sold out`.
 */
export function VariantSelector({
  variants,
  value,
  onChange,
  name,
  label,
  className,
}: VariantSelectorProps) {
  return (
    <fieldset className={cn('min-w-0 border-0 p-0', className)}>
      <legend className="mb-2 text-sm font-medium text-text">{label ?? 'Variant'}</legend>
      <div className="grid gap-2">
        {variants.map((variant) => {
          const selected = value === variant.id;
          const radioId = `variant-${variant.id}`;
          return (
            <div key={variant.id}>
              <input
                type="radio"
                className="peer sr-only"
                name={name ?? 'variant'}
                id={radioId}
                value={variant.id}
                checked={selected}
                onChange={() => onChange(variant.id)}
                disabled={variant.stock === 0}
              />
              <Label
                htmlFor={radioId}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm',
                  selected
                    ? 'border-brand-600 bg-brand-50 text-brand-700'
                    : 'border-border-strong bg-surface text-text',
                  'peer-focus-visible:ring-2 peer-focus-visible:ring-brand-600 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface',
                  'peer-disabled:cursor-not-allowed peer-disabled:opacity-60',
                )}
              >
                <span className="font-medium">{variant.label}</span>
                <span className="flex items-center gap-2">
                  <span>{formatCents(variant.priceCents)}</span>
                  {variant.stock === 0 ? (
                    <span className="text-danger-700">Sold out</span>
                  ) : (
                    <span className="text-sm text-text-muted">{`${variant.stock} left`}</span>
                  )}
                </span>
              </Label>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
