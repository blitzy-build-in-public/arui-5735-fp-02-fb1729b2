import Link from 'next/link';
import { cn } from '@/lib/cn';

export type SellerNavProps = {
  current?: 'dashboard' | 'products' | 'orders' | 'payouts' | 'settings';
  className?: string;
};

type SellerNavKey = NonNullable<SellerNavProps['current']>;

const SELLER_NAV_ITEMS: { key: SellerNavKey; label: string; href: string }[] = [
  { key: 'dashboard', label: 'Dashboard', href: '/seller/dashboard' },
  { key: 'products', label: 'Products', href: '/seller/products' },
  { key: 'orders', label: 'Orders', href: '/seller/orders' },
  { key: 'payouts', label: 'Payouts', href: '/seller/payouts' },
  { key: 'settings', label: 'Settings', href: '/seller/settings' },
];

const NAV_LINK_BASE =
  'rounded px-3 py-2 text-sm text-text-muted hover:bg-surface-muted hover:text-text active:bg-brand-100 active:text-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

const NAV_LINK_ACTIVE = 'bg-brand-50 font-medium text-brand-700';

/**
 * Renders the seller area's section navigation. The active destination arrives as `current` from
 * the seller layout instead of a pathname hook, keeping this a Server Component with no client
 * JavaScript.
 */
export function SellerNav({ current, className }: SellerNavProps) {
  return (
    <nav aria-label="Seller" className={cn('border-b border-border', className)}>
      <ul className="flex flex-wrap gap-1">
        {SELLER_NAV_ITEMS.map((item) => {
          const isCurrent = item.key === current;

          return (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={isCurrent ? 'page' : undefined}
                className={cn(NAV_LINK_BASE, isCurrent && NAV_LINK_ACTIVE)}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
