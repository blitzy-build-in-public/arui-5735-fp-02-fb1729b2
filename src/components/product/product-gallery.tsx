import Image from 'next/image';

import { cn } from '@/lib/cn';

export type ProductGalleryProps = {
  images: { id: string; url: string; altText?: string | null }[];
  title: string;
  className?: string;
};

/** Renders a product's photos as a static grid whose first image is the full-width primary shot. */
export function ProductGallery({ images, title, className }: ProductGalleryProps) {
  if (images.length === 0) {
    return (
      <div
        aria-hidden="true"
        className={cn('aspect-video w-full rounded-lg bg-surface-muted', className)}
      />
    );
  }

  return (
    <div className={cn('grid gap-2 sm:grid-cols-2', className)}>
      {images.map((image, index) => (
        <div
          key={image.id}
          className={cn(
            'relative overflow-hidden rounded-lg bg-surface-muted',
            index === 0 ? 'aspect-video sm:col-span-2' : 'aspect-square',
          )}
        >
          <Image
            src={image.url}
            alt={image.altText ?? `${title} image ${index + 1}`}
            fill
            unoptimized
            className="object-cover"
            sizes={index === 0 ? '100vw' : '(min-width: 640px) 50vw, 100vw'}
          />
        </div>
      ))}
    </div>
  );
}
