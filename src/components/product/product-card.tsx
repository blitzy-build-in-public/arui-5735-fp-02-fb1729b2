import Image from 'next/image';
import Link from 'next/link';

import { Badge } from '@/components/ui/badge';
import { Card, CardBody } from '@/components/ui/card';
import { StarRating } from '@/components/ui/star-rating';
import { cn } from '@/lib/cn';
import { formatCents } from '@/lib/money';

/** Props of `ProductCard`: a serializable product summary plus a container class override merged last. */
export type ProductCardProps = {
  product: {
    id: string;
    slug: string;
    title: string;
    priceCents: number;
    averageRating: number | null;
    ratingCount: number;
    imageUrl?: string | null;
    imageAlt?: string | null;
    inStock: boolean;
    shopName?: string;
  };
  className?: string;
};

/**
 * Renders a catalogue tile for the home, search and storefront grids: one link wrapping the photo
 * and the summary, so the whole card is a single keyboard-reachable target.
 */
export function ProductCard({ product, className }: ProductCardProps): JSX.Element {
  const hasReviews = product.ratingCount > 0;

  return (
    <Card as="article" className={cn('flex h-full flex-col overflow-hidden', className)}>
      <Link
        href={`/products/${product.slug}`}
        className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      >
        <div className="relative aspect-square overflow-hidden rounded-t-lg bg-surface-muted">
          {product.imageUrl ? (
            <Image
              src={product.imageUrl}
              alt={product.imageAlt ?? product.title}
              fill
              unoptimized
              sizes="(min-width: 1024px) 25vw, (min-width: 640px) 50vw, 100vw"
              className="object-cover"
            />
          ) : (
            <div aria-hidden="true" className="h-full w-full bg-surface-muted" />
          )}
        </div>
        <CardBody className="flex flex-col gap-1">
          <h3 className="text-base font-medium text-text">{product.title}</h3>
          <p className="text-text">{formatCents(product.priceCents)}</p>
          {hasReviews ? (
            <StarRating value={product.averageRating ?? 0} count={product.ratingCount} />
          ) : (
            <p className="text-sm text-text-muted">No reviews yet</p>
          )}
          {product.shopName ? <p className="text-sm text-text-muted">{product.shopName}</p> : null}
          <div>
            <Badge tone={product.inStock ? 'success' : 'danger'}>
              {product.inStock ? 'In stock' : 'Sold out'}
            </Badge>
          </div>
        </CardBody>
      </Link>
    </Card>
  );
}
