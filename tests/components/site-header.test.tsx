import type { Session } from 'next-auth';
import type { SessionProviderProps } from 'next-auth/react';

import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '@/components/layout/session-provider';
import { SiteHeader, type SiteHeaderProps } from '@/components/layout/site-header';

vi.mock('next-auth/react', async () => {
  const actual = await vi.importActual<typeof import('next-auth/react')>('next-auth/react');
  const { createElement } = await vi.importActual<typeof import('react')>('react');
  const update = (): Promise<null> => Promise.resolve(null);

  return {
    ...actual,
    // The real provider schedules a session refetch from an effect on mount, which would put an
    // HTTP request and a pending fetch inside a unit test. Seeding next-auth's own session context
    // with the value the provider derives for the same session keeps `useSession()` the real hook
    // with nothing to await and no network to answer.
    SessionProvider: ({ session = null, children }: SessionProviderProps) =>
      createElement(actual.SessionContext.Provider, {
        value:
          session === null
            ? { data: null, status: 'unauthenticated', update }
            : { data: session, status: 'authenticated', update },
        children,
      }),
  };
});

/** A session whose role is `BUYER`: the account row may still own a shop created after sign-in. */
const BUYER_SESSION: Session = {
  expires: '2099-01-01T00:00:00.000Z',
  user: { id: 'user-buyer', name: 'Ada Buyer', email: 'buyer@example.com', role: 'BUYER' },
};

/** A session whose role claim is `SELLER`: frozen at sign-in, so the shop may have gone since. */
const SELLER_SESSION: Session = {
  expires: '2099-01-01T00:00:00.000Z',
  user: { id: 'user-seller', name: 'Sam Seller', email: 'seller@example.com', role: 'SELLER' },
};

/** A session whose role claim is `ADMIN`: an administrator needs no shop to reach the console. */
const ADMIN_SESSION: Session = {
  expires: '2099-01-01T00:00:00.000Z',
  user: { id: 'user-admin', name: 'Avery Admin', email: 'admin@example.com', role: 'ADMIN' },
};

/** Renders the header inside the app's session provider wrapper, seeded with one session. */
function renderHeader(session: Session | null, props: SiteHeaderProps = {}) {
  return render(
    <SessionProvider session={session}>
      <SiteHeader {...props} />
    </SessionProvider>,
  );
}

/** One case of the account menu's entries: the session, the server-read shop flag and what shows. */
type MenuEntryCase = {
  label: string;
  session: Session;
  props: SiteHeaderProps;
  showsSellerEntry: boolean;
  showsAdminEntry: boolean;
};

const MENU_ENTRY_CASES: MenuEntryCase[] = [
  {
    label: 'a buyer whose shop was created after sign-in',
    session: BUYER_SESSION,
    props: { hasShop: true },
    showsSellerEntry: true,
    showsAdminEntry: false,
  },
  {
    label: 'a seller whose shop is present',
    session: SELLER_SESSION,
    props: { hasShop: true },
    showsSellerEntry: true,
    showsAdminEntry: false,
  },
  {
    label: 'a seller whose shop is gone',
    session: SELLER_SESSION,
    props: { hasShop: false },
    showsSellerEntry: false,
    showsAdminEntry: false,
  },
  {
    label: 'a seller when the layout supplied no shop flag',
    session: SELLER_SESSION,
    props: {},
    showsSellerEntry: false,
    showsAdminEntry: false,
  },
  {
    label: 'an administrator without a shop',
    session: ADMIN_SESSION,
    props: { hasShop: false },
    showsSellerEntry: true,
    showsAdminEntry: true,
  },
];

/** Opens the account menu from its trigger and returns the menu element. */
async function openAccountMenu(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  const trigger = document.querySelector<HTMLButtonElement>(
    'nav[aria-label="Account"] button[aria-haspopup="menu"]',
  );

  if (trigger === null) {
    throw new Error('The account menu trigger is not rendered for this session');
  }

  await user.click(trigger);

  return screen.getByRole('menu', { name: 'Account menu' });
}

describe('SiteHeader', () => {
  it('shows the signed-in user in the account menu trigger, with the menu closed', () => {
    renderHeader(BUYER_SESSION, { hasShop: false });

    const trigger = screen.getByRole('button', { name: 'Ada Buyer' });

    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('renders the Sign in link and no account menu trigger for a guest', () => {
    renderHeader(null);

    const account = screen.getByRole('navigation', { name: 'Account' });

    expect(within(account).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(account.querySelector('button[aria-haspopup="menu"]')).toBeNull();
  });

  it.each(MENU_ENTRY_CASES)(
    'shows the seller entry from hasShop and the Admin entry from the role for $label',
    async ({ session, props, showsSellerEntry, showsAdminEntry }) => {
      const user = userEvent.setup();
      renderHeader(session, props);

      const menu = await openAccountMenu(user);

      if (showsSellerEntry) {
        expect(within(menu).getByRole('menuitem', { name: 'Seller dashboard' })).toHaveAttribute(
          'href',
          '/seller/dashboard',
        );
      } else {
        expect(within(menu).queryByRole('menuitem', { name: 'Seller dashboard' })).toBeNull();
      }

      if (showsAdminEntry) {
        expect(within(menu).getByRole('menuitem', { name: 'Admin' })).toHaveAttribute(
          'href',
          '/admin/users',
        );
      } else {
        expect(within(menu).queryByRole('menuitem', { name: 'Admin' })).toBeNull();
      }
    },
  );
});

describe('SiteHeader account menu', () => {
  it('opens on the trigger, exposing aria-expanded and focusing the first entry', async () => {
    const user = userEvent.setup();
    renderHeader(BUYER_SESSION, { hasShop: false });

    const trigger = screen.getByRole('button', { name: 'Ada Buyer' });

    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);

    const menu = screen.getByRole('menu', { name: 'Account menu' });

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAttribute('aria-controls', menu.id);
    expect(within(menu).getByRole('menuitem', { name: 'Account orders' })).toHaveFocus();
  });

  it('closes on Escape and hands focus back to the trigger', async () => {
    const user = userEvent.setup();
    renderHeader(BUYER_SESSION, { hasShop: false });

    await openAccountMenu(user);
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ada Buyer' })).toHaveFocus();
  });

  it('closes on a pointerdown outside the account landmark', async () => {
    const user = userEvent.setup();
    renderHeader(BUYER_SESSION, { hasShop: false });

    await openAccountMenu(user);
    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes when one of its own entries activates', async () => {
    const user = userEvent.setup();
    // jsdom has no router: Next's Link takes over the navigation itself in the browser, so the
    // anchor's default action is cancelled here to keep the click local to the test.
    const cancelNavigation = (event: MouseEvent): void => event.preventDefault();
    document.addEventListener('click', cancelNavigation);

    try {
      renderHeader(BUYER_SESSION, { hasShop: false });

      await openAccountMenu(user);
      await user.click(screen.getByRole('menuitem', { name: 'Account orders' }));

      expect(screen.queryByRole('menu')).toBeNull();
    } finally {
      document.removeEventListener('click', cancelNavigation);
    }
  });

  it('stays open while keyboard focus moves between the landmark\'s own controls', async () => {
    const user = userEvent.setup();
    renderHeader(BUYER_SESSION, { hasShop: false });

    await openAccountMenu(user);

    await user.tab();
    expect(screen.getByRole('menuitem', { name: 'Wishlist' })).toHaveFocus();
    expect(screen.getByRole('menu', { name: 'Account menu' })).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
    expect(screen.getByRole('menu', { name: 'Account menu' })).toBeInTheDocument();
  });

  it('closes as soon as keyboard focus leaves the landmark, tabbing past the last entry', async () => {
    const user = userEvent.setup();
    render(
      <SessionProvider session={BUYER_SESSION}>
        <SiteHeader hasShop={false} />
        <a href="/after-header">Page content</a>
      </SessionProvider>,
    );

    await openAccountMenu(user);
    await user.tab();
    await user.tab();

    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
    expect(screen.getByRole('menu', { name: 'Account menu' })).toBeInTheDocument();

    await user.tab();

    expect(screen.getByRole('link', { name: 'Page content' })).toHaveFocus();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ada Buyer' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('closes when focus leaves the landmark with no destination to hand it to', async () => {
    const user = userEvent.setup();
    renderHeader(BUYER_SESSION, { hasShop: false });

    const menu = await openAccountMenu(user);

    fireEvent.focusOut(within(menu).getByRole('menuitem', { name: 'Account orders' }), {
      relatedTarget: null,
    });

    expect(screen.queryByRole('menu')).toBeNull();
  });
});
