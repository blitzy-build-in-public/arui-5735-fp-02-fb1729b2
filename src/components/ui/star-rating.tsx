import type { ReactElement } from 'react';
import { Star, StarHalf } from 'lucide-react';

import { StarRatingInput } from '@/components/ui/star-rating-input';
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
 * Renders a 1-5 star rating as a server-rendered read-only display or, when `interactive` is true,
 * as the `StarRatingInput` client radio group.
 *
 * Display form (`interactive` falsy): this module stays a Server Component, so the read-only
 * path ships no client JavaScript; the five stars sit in a `role="img"` span labelled
 * `Rated <value> out of 5` with one decimal place — for example `Rated 4.5 out of 5` — and that
 * label is the stars' whole text alternative, so every star is `aria-hidden="true"`. Star index
 * 1-5 is full when `value >= index`, half when `value >= index - 0.5` and empty otherwise. A
 * defined `count` renders after the stars as a visible `(<count>)` hidden from assistive
 * technology, paired with its own screen-reader text `<count> review` for a count of 1 and
 * `<count> reviews` otherwise.
 *
 * Input form (`interactive` true): renders the client `StarRatingInput`, a `radiogroup` named by
 * `label` (default `Rating`) holding five native radios, so arrow keys move and select between
 * the values 1-5. `onChange` is expected in this mode and receives the chosen value; each radio
 * is named `1 star` … `5 stars` for assistive technology, and keyboard focus is drawn on the star
 * through the peer ring.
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
      <StarRatingInput
        value={value}
        onChange={onChange}
        name={name}
        label={label}
        className={className}
      />
    );
  }

  const accessibleLabel = `Rated ${value.toFixed(1)} out of 5`;

  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      <span role="img" aria-label={accessibleLabel} className="inline-flex items-center gap-1">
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
      </span>
      {count !== undefined ? (
        <>
          <span aria-hidden="true" className="text-sm text-text-muted">
            ({count})
          </span>
          <span className="sr-only">{count === 1 ? '1 review' : `${count} reviews`}</span>
        </>
      ) : null}
    </span>
  );
}
