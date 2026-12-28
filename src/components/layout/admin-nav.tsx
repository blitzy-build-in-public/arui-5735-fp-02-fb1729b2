import Link from 'next/link';

import { cn } from '@/lib/cn';

export type AdminNavProps = {
  current?: 'users' | 'disputes' | 'settings';
  className?: string;
};

type AdminNavKey = NonNullable<AdminNavProps['current']>;

const ADMIN_NAV_ITEMS: { key: AdminNavKey; label: string; href: string }[] = [
  { key: 'users', label: 'Users', href: '/admin/users' },
  { key: 'disputes', label: 'Disputes', href: '/admin/disputes' },
  { key: 'settings', label: 'Settings', href: '/admin/settings' },
];

const LINK_BASE =
  'rounded px-3 py-2 text-sm text-text-muted hover:bg-surface-muted hover:text-text active:bg-brand-100 active:text-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

const LINK_ACTIVE = 'bg-brand-50 font-medium text-brand-700';

/**
 * Renders the admin section's navigation landmark. The active entry comes in as the `current`
 * prop because this is a Server Component with no access to the pathname, and the active state is
 * exposed both as `aria-current="page"` and as the brand token pair so it never rests on colour
 * alone.
 */
export function AdminNav({ current, className }: AdminNavProps) {
  return (
    <nav aria-label="Admin" className={cn('border-b border-border', className)}>
      <ul className="flex flex-wrap gap-1">
        {ADMIN_NAV_ITEMS.map((item) => {
          const isCurrent = item.key === current;

          return (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={isCurrent ? 'page' : undefined}
                className={cn(LINK_BASE, isCurrent && LINK_ACTIVE)}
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
