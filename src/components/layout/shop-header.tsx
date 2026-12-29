import Image from 'next/image';

import { Avatar } from '@/components/ui/avatar';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { StarRating } from '@/components/ui/star-rating';
import { cn } from '@/lib/cn';

export type ShopHeaderProps = {
  shop: {
    name: string;
    slug: string;
    bannerUrl?: string | null;
    logoUrl?: string | null;
    about?: string | null;
    locationCity: string;
    locationRegion: string;
    locationCountry: string;
  };
  rating?: { average: number | null; count: number };
  className?: string;
};

/**
 * Renders the public storefront's identity panel: banner, logo, shop name, location, rating
 * summary and the about panel, all from the shop record the storefront page has already loaded.
 *
 * A Server Component with no state, no client boundary and no data fetching, so a test can render
 * it from props alone. It deliberately renders no `<header>` element: the root layout's site
 * header owns the page's one banner landmark, and the shop name is the page's only `<h1>`.
 */
export function ShopHeader({ shop, rating, className }: ShopHeaderProps) {
  const location = [shop.locationCity, shop.locationRegion, shop.locationCountry].join(', ');
  // A whitespace-only about text is treated as absent so an empty panel never renders.
  const about = shop.about && shop.about.trim() !== '' ? shop.about : null;

  return (
    <div className={cn('space-y-4', className)}>
      <div className="relative h-40 w-full overflow-hidden rounded-lg bg-surface-muted sm:h-56">
        {shop.bannerUrl ? (
          // Decorative: the shop name renders as adjacent text. `unoptimized` lets the seeded
          // `/seed/*.svg` placeholders through next/image without `dangerouslyAllowSVG`, and
          // Cloudinary delivery URLs already carry their own transforms.
          <Image src={shop.bannerUrl} alt="" fill unoptimized className="object-cover" />
        ) : null}
      </div>

      <Card>
        <CardBody className="flex items-start gap-4">
          {/* Decorative: the adjacent heading names the shop, so an empty alt keeps the logo from
              announcing the name a second time. */}
          <Avatar src={shop.logoUrl} fallback={shop.name} alt="" size="lg" />
          <div className="min-w-0 space-y-1">
            <h1 className="text-2xl font-semibold text-text">{shop.name}</h1>
            <p className="text-sm text-text-muted">{location}</p>
            {rating && rating.count > 0 ? (
              <StarRating value={rating.average ?? 0} count={rating.count} />
            ) : (
              <p className="text-sm text-text-muted">No reviews yet</p>
            )}
          </div>
        </CardBody>
      </Card>

      {about ? (
        <Card>
          <CardHeader title="About" />
          <CardBody>
            <p className="whitespace-pre-line text-text">{about}</p>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
