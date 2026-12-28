'use client';

import type { ReactElement } from 'react';
import { Star } from 'lucide-react';

import { cn } from '@/lib/cn';

/** The one-based star positions a rating is chosen from, in ascending order. */
const STAR_POSITIONS = Array.from({ length: 5 }, (_unused, index) => index + 1);

export type StarRatingInputProps = {
  value: number;
  onChange?: (value: number) => void;
  name?: string;
  label?: string;
  className?: string;
};

/**
 * Renders the interactive half of `StarRating` as a `radiogroup` named by `label` (default
 * `Rating`) holding five native radios, so arrow keys move and select between the values 1-5.
 * `onChange` receives the chosen value; each radio is named `1 star` … `5 stars` for assistive
 * technology, and keyboard focus is drawn on the star through the peer ring.
 */
export function StarRatingInput({
  value,
  onChange,
  name,
  label,
  className,
}: StarRatingInputProps): ReactElement {
  return (
    <div
      role="radiogroup"
      aria-label={label ?? 'Rating'}
      className={cn('inline-flex items-center gap-1', className)}
    >
      {STAR_POSITIONS.map((star) => {
        const isFilled = value >= star;

        return (
          <label key={star} className="cursor-pointer">
            <input
              type="radio"
              className="peer sr-only"
              name={name ?? 'rating'}
              value={star}
              checked={value === star}
              onChange={() => onChange?.(star)}
            />
            <span
              className={cn(
                'inline-flex rounded',
                isFilled ? 'text-brand-600' : 'text-border-strong',
                'peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-brand-600 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface',
              )}
            >
              <Star aria-hidden="true" fill={isFilled ? 'currentColor' : 'none'} className="h-6 w-6" />
              <span className="sr-only">{star === 1 ? '1 star' : `${star} stars`}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
