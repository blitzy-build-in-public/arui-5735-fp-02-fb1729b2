'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import Link from 'next/link';
import { ShoppingCart, Store } from 'lucide-react';
import { signOut, useSession } from 'next-auth/react';

import { SearchBar } from '@/components/search/search-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

/**
 * Props of {@link SiteHeader}: the cart count and the shop flag the root layout reads server-side,
 * and a class override merged last.
 */
export type SiteHeaderProps = { cartCount?: number; hasShop?: boolean; className?: string };

/** Focus ring shared by every navigation link in the header, on the brand focus token. */
const FOCUS_RING_CLASSES = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600';

/** Row classes for the account menu entries; the inset ring keeps the focus outline inside the list. */
const MENU_ITEM_CLASSES =
  'block px-3 py-2 text-sm text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-inset';

/**
 * Application header rendered by the root layout on every page: brand link, site search, cart
 * link with its count badge, the "Start selling" entry to seller onboarding and the account area.
 *
 * A Client Component because the account menu holds open/closed state and the sign-out control is
 * an event handler calling next-auth's `signOut`. It fetches nothing: the signed-in user arrives
 * through `useSession()` from the provider the root layout renders above it, while `cartCount` and
 * `hasShop` are props the layout reads server-side on every request.
 *
 * The seller entry follows `hasShop` rather than the session's role claim: `jwt` copies `role` into
 * the token once at sign-in, so a buyer who has just created a shop would see no seller entry until
 * their next sign-in and a demoted seller would keep seeing one. An administrator is shown the
 * entry without owning a shop, so a role of `ADMIN` admits it either way.
 *
 * The menu closes on Escape, on a pointerdown outside it, when one of its own entries activates and
 * as soon as keyboard focus leaves the account landmark — tabbing past the last entry included.
 * This component reads no router hook, since nothing else in it navigates.
 */
export function SiteHeader({ cartCount = 0, hasShop = false, className }: SiteHeaderProps) {
  const { data: session, status } = useSession();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const menuId = useId();

  const user = session?.user;
  const isAuthenticated = status === 'authenticated' && user != null;
  const role = user?.role;
  const canSell = hasShop || role === 'ADMIN';
  const isAdmin = role === 'ADMIN';
  const displayName = user?.name ?? user?.email ?? 'Account';

  // Document-level dismissal while the menu is open: Escape closes it and hands focus back to the
  // trigger; a pointerdown anywhere outside the account landmark closes it without stealing focus.
  useEffect(() => {
    if (!open || !isAuthenticated) return;

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    function handlePointerDown(event: PointerEvent): void {
      if (!navRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open, isAuthenticated]);

  // Keyboard focus lands on the first menu entry as soon as the menu opens, so the list is
  // operable from the keyboard straight after activating the trigger.
  useEffect(() => {
    if (!open || !isAuthenticated) return;
    listRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open, isAuthenticated]);

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLUListElement>): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

    const items = listRef.current
      ? Array.from(listRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      : [];
    const lastIndex = items.length - 1;
    if (lastIndex < 0) return;

    const currentIndex = items.findIndex((item) => item === document.activeElement);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex =
      currentIndex === -1
        ? delta === 1
          ? 0
          : lastIndex
        : (currentIndex + delta + items.length) % items.length;
    const nextItem = items[nextIndex];

    if (nextItem) {
      event.preventDefault();
      nextItem.focus();
    }
  }

  // React maps `onBlur` to the bubbling `focusout` event, so one handler on the account landmark
  // sees focus leave the trigger or any menu entry. Focus moving between controls inside the
  // landmark keeps the menu open; focus landing anywhere else — the next tab stop after the last
  // entry, or nothing at all when the window itself loses focus — closes it, so tabbing past the
  // list never leaves the menu stranded open over the page's controls.
  function handleNavBlur(event: ReactFocusEvent<HTMLElement>): void {
    if (!open) return;

    const nextFocus = event.relatedTarget as Node | null;
    if (nextFocus === null || !navRef.current?.contains(nextFocus)) {
      setOpen(false);
    }
  }

  function handleSignOut(): void {
    setOpen(false);
    void signOut({ callbackUrl: '/' });
  }

  return (
    <header className={cn('sticky top-0 z-10 border-b border-border bg-surface', className)}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-3">
        <Link
          href="/"
          className={cn('inline-flex items-center gap-2 rounded px-1 py-1', FOCUS_RING_CLASSES)}
        >
          <Store className="h-5 w-5" aria-hidden="true" />
          <span className="font-semibold text-brand-700">Handmade</span>
        </Link>

        <SearchBar className="flex-1 min-w-40" />

        <Link
          href="/cart"
          aria-label={cartCount > 0 ? `Cart, ${cartCount} items` : 'Cart'}
          className={cn(
            'inline-flex items-center gap-1 rounded p-1 text-text hover:bg-surface-muted',
            FOCUS_RING_CLASSES,
          )}
        >
          <ShoppingCart className="h-5 w-5" aria-hidden="true" />
          {cartCount > 0 ? <Badge tone="neutral">{cartCount}</Badge> : null}
        </Link>

        <Link
          href="/seller/onboarding"
          className={cn(
            'rounded px-2 py-1 text-sm font-medium text-brand-700 hover:bg-brand-50',
            FOCUS_RING_CLASSES,
          )}
        >
          Start selling
        </Link>

        <nav ref={navRef} aria-label="Account" className="relative" onBlur={handleNavBlur}>
          {isAuthenticated ? (
            <>
              <Button
                ref={triggerRef}
                variant="ghost"
                size="sm"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={menuId}
                onClick={() => setOpen((value) => !value)}
              >
                {displayName}
              </Button>

              {open ? (
                <ul
                  id={menuId}
                  ref={listRef}
                  role="menu"
                  aria-label="Account menu"
                  className="absolute right-0 z-10 mt-2 w-48 rounded-lg border border-border bg-surface-raised py-1 shadow-lg"
                  onKeyDown={handleMenuKeyDown}
                >
                  <li role="none">
                    <Link
                      role="menuitem"
                      href="/account/orders"
                      className={MENU_ITEM_CLASSES}
                      onClick={() => setOpen(false)}
                    >
                      Account orders
                    </Link>
                  </li>
                  <li role="none">
                    <Link
                      role="menuitem"
                      href="/account/wishlist"
                      className={MENU_ITEM_CLASSES}
                      onClick={() => setOpen(false)}
                    >
                      Wishlist
                    </Link>
                  </li>
                  {canSell ? (
                    <li role="none">
                      <Link
                        role="menuitem"
                        href="/seller/dashboard"
                        className={MENU_ITEM_CLASSES}
                        onClick={() => setOpen(false)}
                      >
                        Seller dashboard
                      </Link>
                    </li>
                  ) : null}
                  {isAdmin ? (
                    <li role="none">
                      <Link
                        role="menuitem"
                        href="/admin/users"
                        className={MENU_ITEM_CLASSES}
                        onClick={() => setOpen(false)}
                      >
                        Admin
                      </Link>
                    </li>
                  ) : null}
                  <li role="none">
                    <Button
                      variant="ghost"
                      role="menuitem"
                      type="button"
                      className="w-full justify-start rounded-none px-3 py-2 text-sm"
                      onClick={handleSignOut}
                    >
                      Sign out
                    </Button>
                  </li>
                </ul>
              ) : null}
            </>
          ) : (
            <Button asChild>
              <Link href="/login">Sign in</Link>
            </Button>
          )}
        </nav>
      </div>
    </header>
  );
}
