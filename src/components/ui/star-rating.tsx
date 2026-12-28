'use client';

import type { ReactElement } from 'react';
import { Star, StarHalf } from 'lucide-react';

import { cn } from '@/lib/cn';

/** The one-based star positions a rating is drawn across, in ascending order. */
const STAR_POSITIONS = Array.from({ length: 5 }, (_unused, index) => index + 1);

export type StarRatingProps = {
  value: number;
  count?: number;
  interactive?: boolean;
  onChange?: (value: number) => void;
  name?: string;
  label?: string;
  className?: string;
};

type DisplayStarKind = 'full' | 'half' | 'empty';

/** Classifies star `index`: full at or above it, half within half a point below it. */
function displayStarKind(value: number, index: number): DisplayStarKind {
  if (value >= index) {
    return 'full';
  }

  if (value >= index - 0.5) {
    return 'half';
  }

  return 'empty';
}

/**
 * Renders a 1-5 star rating as a read-only display or as a radio-group input.
 *
 * Display form (`interactive` falsy): the root is `role="img"` labelled
 * `Rated <value> out of 5` with one decimal place — for example `Rated 4.5 out of 5` — and that
 * label is the rating's whole text alternative, so every star is `aria-hidden="true"`. Star
 * index 1-5 is full when `value >= index`, half when `value >= index - 0.5` and empty otherwise.
 * A defined `count` renders as `(<count>)` after the stars.
 *
 * Input form (`interactive` true): a `radiogroup` named by `label` (default `Rating`) holding
 * five native radios, so arrow keys move and select between the values 1-5. `onChange` is
 * expected in this mode and receives the chosen value; each radio is named `1 star` … `5 stars`
 * for assistive technology, and keyboard focus is drawn on the star through the peer ring.
 */
export function StarRating({
  value,
  count,
  interactive,
  onChange,
  name,
  label,
  className,
}: StarRatingProps): ReactElement {
  if (interactive) {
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

  return (
    <span
      role="img"
      aria-label={`Rated ${value.toFixed(1)} out of 5`}
      className={cn('inline-flex items-center gap-1', className)}
    >
      {STAR_POSITIONS.map((index) => {
        const kind = displayStarKind(value, index);

        if (kind === 'full') {
          return (
            <Star key={index} aria-hidden="true" fill="currentColor" className="h-4 w-4 text-brand-600" />
          );
        }

        if (kind === 'half') {
          return (
            <StarHalf key={index} aria-hidden="true" fill="currentColor" className="h-4 w-4 text-brand-600" />
          );
        }

        return <Star key={index} aria-hidden="true" className="h-4 w-4 text-border-strong" />;
      })}
      {count !== undefined ? <span className="text-sm text-text-muted">({count})</span> : null}
    </span>
  );
}
