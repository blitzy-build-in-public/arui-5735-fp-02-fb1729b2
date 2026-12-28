import type { ReactElement } from 'react';
import Image from 'next/image';

import { cn } from '@/lib/cn';

export type AvatarProps = {
  /** Logo URL; `null`, `undefined` or an empty value renders the initials instead. */
  src?: string | null;
  /** Shop or person name: the image's accessible name, and the source of the fallback initial. */
  fallback: string;
  /** Overrides the name as the image's alt text; pass `''` where the avatar is decorative. */
  alt?: string;
  /** Diameter bucket: `sm` 32px, `md` 40px, `lg` 56px. */
  size?: 'sm' | 'md' | 'lg';
  /** Merged last onto whichever circle renders, so a caller's utilities win on conflict. */
  className?: string;
};

// Each table is keyed by the whole `size` union, so `noUncheckedIndexedAccess` resolves every
// lookup to a value rather than `| undefined`.
const SIZE_PIXELS = { sm: 32, md: 40, lg: 56 } as const;
const SIZE_CLASSES = { sm: 'h-8 w-8', md: 'h-10 w-10', lg: 'h-14 w-14' } as const;
const TEXT_CLASSES = { sm: 'text-sm', md: 'text-sm', lg: 'text-lg' } as const;

/**
 * Renders a circular avatar: the logo image when `src` is set, otherwise the fallback's initial.
 *
 * `src` is optional — `null`, `undefined` or an empty value renders the initials in its place.
 * `size` picks one of three buckets: `sm` is 32px, `md` 40px and `lg` 56px. The image carries
 * `unoptimized` so both the local `/seed/*.svg` placeholders and `res.cloudinary.com` delivery
 * URLs render as-is: an SVG needs `dangerouslyAllowSVG` to pass Next's optimizer, and Cloudinary
 * already performs the format and size transforms. The fallback circle is `aria-hidden` because
 * its initial only stands in for a name the surrounding UI renders as text, so screen readers
 * must not announce a stray letter.
 */
export function Avatar({ src, fallback, alt, size = 'md', className }: AvatarProps): ReactElement {
  const imageSrc = typeof src === 'string' && src.trim() !== '' ? src : null;

  if (imageSrc !== null) {
    return (
      <span
        className={cn(
          'relative inline-flex overflow-hidden rounded-full bg-surface-muted',
          SIZE_CLASSES[size],
          className,
        )}
      >
        <Image
          src={imageSrc}
          alt={alt ?? fallback}
          width={SIZE_PIXELS[size]}
          height={SIZE_PIXELS[size]}
          unoptimized
          className="h-full w-full object-cover"
        />
      </span>
    );
  }

  const trimmedFallback = fallback.trim();
  // Code points rather than `charAt(0)`: a name starting with an astral character would otherwise
  // hand back half a surrogate pair and render as a replacement glyph.
  const initial = (Array.from(trimmedFallback).at(0) ?? '?').toUpperCase();

  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex items-center justify-center rounded-full bg-brand-100 font-medium text-brand-700',
        SIZE_CLASSES[size],
        TEXT_CLASSES[size],
        className,
      )}
    >
      {initial}
    </span>
  );
}
