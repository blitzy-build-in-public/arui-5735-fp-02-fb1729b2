import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Session } from 'next-auth';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The root layout is a Server Component that resolves three inputs before it renders anything:
// the next-auth session, the viewer's account row and the cart's item count. Each read is stubbed
// so the shell's composition is asserted with no request scope, session cookie or database behind
// it, and so a read the layout forgets or a call the layout skips is observable.
const serverReads = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  getCurrentUser: vi.fn(),
  getCart: vi.fn(),
}));

vi.mock('next-auth', () => ({ getServerSession: serverReads.getServerSession }));
vi.mock('@/server/auth/session', () => ({ getCurrentUser: serverReads.getCurrentUser }));
vi.mock('@/server/cart/queries', () => ({ getCart: serverReads.getCart }));

import RootLayout, { metadata } from '@/app/layout';

/** The directory the shell's icon URLs resolve into: a root-relative URL is a file in `public/`. */
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');

/** One declared icon: a bare URL, or the descriptor the link tag is built from. */
type DeclaredEntry = string | URL | { url: string | URL; type?: string };

/** One icon the shell declares: its served URL and, when stated, the MIME type of its link tag. */
type DeclaredIcon = { url: string; type: string | undefined };

/**
 * Next's `metadata.icons` accepts a single URL, a list of them, or an `Icons` map, so the shell's
 * declaration is flattened to the icon list the head's link tags are built from.
 */
function readDeclaredIcons(): DeclaredIcon[] {
  const icons = metadata.icons;
  if (!icons) {
    return [];
  }

  let declared: DeclaredEntry | DeclaredEntry[] | undefined;
  if (Array.isArray(icons)) {
    declared = icons;
  } else if (typeof icons === 'string' || icons instanceof URL) {
    declared = icons;
  } else {
    declared = icons.icon;
  }
  const entries = Array.isArray(declared) ? declared : declared ? [declared] : [];

  return entries.map((entry) =>
    typeof entry === 'string' || entry instanceof URL
      ? { url: entry.toString(), type: undefined }
      : { url: entry.url.toString(), type: entry.type },
  );
}

/** The shell's declared icons, read once for the assertions below. */
const DECLARED_ICONS = readDeclaredIcons();

/** A signed-in buyer's session as the layout receives it from next-auth. */
const BUYER_SESSION: Session = {
  expires: '2099-01-01T00:00:00.000Z',
  user: { id: 'user-buyer', name: 'Ada Buyer', email: 'buyer@example.com', role: 'BUYER' },
};

/** The account row `getCurrentUser()` returns for that buyer: a buyer with no shop. */
const BUYER_ACCOUNT = {
  id: 'user-buyer',
  email: 'buyer@example.com',
  name: 'Ada Buyer',
  role: 'BUYER',
  suspendedAt: null,
  shop: null,
};

/** A cart read with no rows: the shape `getCart` returns for a visitor with no cart yet. */
const EMPTY_CART = { cartId: null, shops: [], itemCount: 0, subtotalCents: 0 };

/** One header control the plan places on every page, as the header renders it. */
type AccountCase = { label: string; session: Session | null; menuTriggerName: string | null };

const ACCOUNT_CASES: AccountCase[] = [
  { label: 'a guest', session: null, menuTriggerName: null },
  { label: 'a signed-in buyer', session: BUYER_SESSION, menuTriggerName: 'Ada Buyer' },
];

/** The markup the layout rendered and the document parsed from it, as a browser receives it. */
type RenderedShell = { html: string; shell: Document };

/** Renders the root layout around a marker element and parses the result into a document. */
async function renderShell(): Promise<RenderedShell> {
  const html = renderToStaticMarkup(
    await RootLayout({ children: <p id="route-output">route content</p> }),
  );

  return { html, shell: new DOMParser().parseFromString(html, 'text/html') };
}

/** The one element a selector matches, failing loudly when it matches none or several. */
function requireOne<T extends Element>(root: ParentNode, selector: string): T {
  const matches = Array.from(root.querySelectorAll<T>(selector));
  const [first] = matches;

  if (first === undefined || matches.length !== 1) {
    throw new Error(`Expected exactly one ${selector}, found ${matches.length}`);
  }

  return first;
}

/**
 * The root layout is a Server Component, so awaiting it and rendering the returned tree to static
 * markup is how a test observes what every route mounts around its own output: the document shell,
 * the site header before the route's content, the route's content, and the single site footer after
 * it — with no `<main>` landmark of the layout's own.
 */
describe('RootLayout', () => {
  beforeEach(() => {
    serverReads.getServerSession.mockReset();
    serverReads.getCurrentUser.mockReset();
    serverReads.getCart.mockReset();
    serverReads.getCart.mockResolvedValue(EMPTY_CART);
  });

  it('renders the route output between the single site header and the single site footer', async () => {
    serverReads.getServerSession.mockResolvedValue(null);

    const { html, shell } = await renderShell();

    expect(html).toContain('<html lang="en">');
    expect(html).toContain(
      '<body class="flex min-h-screen flex-col bg-surface font-sans text-text">',
    );

    const header = requireOne<HTMLElement>(shell, 'header');
    const route = requireOne<HTMLElement>(shell, '#route-output');
    const footer = requireOne<HTMLElement>(shell, 'footer');

    // The body is a flex column and no page's `<main>` grows, so the footer's `mt-auto` is what
    // absorbs the column's free space and keeps a short page's footer at the bottom of the viewport
    // rather than stopping mid-document with blank space beneath it.
    expect(footer.classList.contains('mt-auto')).toBe(true);

    requireOne(shell, 'footer nav[aria-label="Footer"]');
    expect(header.compareDocumentPosition(route) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(route.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('mounts the site search, the cart link and the "Start selling" link in the header', async () => {
    serverReads.getServerSession.mockResolvedValue(null);

    const { shell } = await renderShell();
    const header = requireOne<HTMLElement>(shell, 'header');

    const startSelling = requireOne<HTMLAnchorElement>(header, 'a[href="/seller/onboarding"]');
    expect(startSelling.textContent).toBe('Start selling');

    const searchForm = requireOne<HTMLFormElement>(header, 'form[role="search"]');
    expect(searchForm.getAttribute('action')).toBe('/search');
    expect(searchForm.getAttribute('method')).toBe('get');

    const cartLink = requireOne<HTMLAnchorElement>(header, 'a[href="/cart"]');
    expect(cartLink.getAttribute('aria-label')).toBe('Cart');
    expect(cartLink.textContent).toBe('');
  });

  it('renders the cart count the layout read from the cart domain', async () => {
    serverReads.getServerSession.mockResolvedValue(BUYER_SESSION);
    serverReads.getCurrentUser.mockResolvedValue(BUYER_ACCOUNT);
    serverReads.getCart.mockResolvedValue({ ...EMPTY_CART, cartId: 'cart-1', itemCount: 3 });

    const { shell } = await renderShell();
    const cartLink = requireOne<HTMLAnchorElement>(
      requireOne<HTMLElement>(shell, 'header'),
      'a[href="/cart"]',
    );

    expect(cartLink.getAttribute('aria-label')).toBe('Cart, 3 items');
    expect(cartLink.textContent).toBe('3');
  });

  it.each(ACCOUNT_CASES)('renders the account area for $label', async ({ session, menuTriggerName }) => {
    serverReads.getServerSession.mockResolvedValue(session);
    serverReads.getCurrentUser.mockResolvedValue(BUYER_ACCOUNT);

    const { shell } = await renderShell();
    const account = requireOne<HTMLElement>(shell, 'nav[aria-label="Account"]');
    const menuTrigger = account.querySelector('button[aria-haspopup="menu"]');

    if (menuTriggerName === null) {
      expect(menuTrigger).toBeNull();
      expect(requireOne<HTMLAnchorElement>(account, 'a[href="/login"]').textContent).toBe('Sign in');
    } else {
      expect(menuTrigger?.textContent).toBe(menuTriggerName);
      expect(menuTrigger?.getAttribute('aria-expanded')).toBe('false');
      expect(account.querySelector('a[href="/login"]')).toBeNull();
    }
  });

  it('reads the shop row only for a signed-in viewer and hands getCart the guest owner for a guest', async () => {
    serverReads.getServerSession.mockResolvedValue(null);

    await renderShell();

    expect(serverReads.getServerSession).toHaveBeenCalledTimes(1);
    expect(serverReads.getCurrentUser).not.toHaveBeenCalled();
    expect(serverReads.getCart).toHaveBeenCalledTimes(1);
    expect(serverReads.getCart).toHaveBeenCalledWith(null);
  });

  it('reads the signed-in viewer\'s shop row and that user\'s cart', async () => {
    serverReads.getServerSession.mockResolvedValue(BUYER_SESSION);
    serverReads.getCurrentUser.mockResolvedValue(BUYER_ACCOUNT);

    await renderShell();

    expect(serverReads.getServerSession).toHaveBeenCalledTimes(1);
    expect(serverReads.getCurrentUser).toHaveBeenCalledTimes(1);
    expect(serverReads.getCart).toHaveBeenCalledTimes(1);
    expect(serverReads.getCart).toHaveBeenCalledWith('user-buyer');
  });

  it('renders no main landmark of its own, leaving every page to supply the one main landmark', async () => {
    serverReads.getServerSession.mockResolvedValue(BUYER_SESSION);
    serverReads.getCurrentUser.mockResolvedValue(BUYER_ACCOUNT);

    const { html, shell } = await renderShell();

    expect(html).not.toContain('<main');
    expect(shell.querySelector('main')).toBeNull();
  });

  /**
   * Every document renders the shell, so the shell is where the site icon is declared: a declared
   * URL with no asset behind it brings back the browser's 404 and its console error on every page
   * load, and an ICO without its directory header is rejected by the browser as an icon.
   */
  it('declares an icon for the browser fallback request for /favicon.ico', () => {
    const urls = DECLARED_ICONS.map((icon) => icon.url);

    expect(urls).toContain('/favicon.ico');
  });

  it.each(DECLARED_ICONS)('ships the asset $url resolves to', ({ url }) => {
    expect(url.startsWith('/')).toBe(true);

    const asset = readFileSync(path.join(PUBLIC_DIR, url));

    expect(asset.byteLength).toBeGreaterThan(0);
    if (url.endsWith('.ico')) {
      // ICO directory header: reserved 0, type 1 (icon), then the image count — a non-zero count
      // is what makes the file a usable icon rather than a renamed bitmap.
      expect([...asset.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
      expect(asset.readUInt16LE(4)).toBeGreaterThan(0);
    }
  });
});
