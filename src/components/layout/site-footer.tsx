import Link from 'next/link';

import { cn } from '@/lib/cn';

export type SiteFooterProps = { className?: string };

const FOOTER_LINKS = [
  { href: '/', label: 'Home' },
  { href: '/search', label: 'Search' },
  { href: '/seller/onboarding', label: 'Start selling' },
] as const;

/**
 * Renders the page's single footer landmark: the product line with a render-time copyright year
 * and the internal navigation links this application serves. A Server Component with no state and
 * no data fetching, so the root layout can render it without a client boundary.
 */
export function SiteFooter({ className }: SiteFooterProps) {
  const year = new Date().getUTCFullYear();

  return (
    <footer className={cn('border-t border-border bg-surface-muted', className)}>
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-6 text-sm text-text-muted sm:flex-row sm:items-center sm:justify-between">
        <p>Handmade — a marketplace for independent makers. © {year}</p>
        <nav aria-label="Footer">
          <ul className="flex flex-wrap gap-4">
            {FOOTER_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="rounded text-text-muted hover:text-text hover:underline active:text-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-muted"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}
