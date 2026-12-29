/**
 * App Router root layout: the single `<html>`/`<body>` shell every route renders inside.
 */
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getServerSession } from 'next-auth';

// The design tokens: `tailwind.config.ts` wraps every colour token around the
// `--color-*` custom properties declared in `globals.css`, and Next.js serves a
// global stylesheet only when the root layout imports it — without this import the
// theme compiles to nothing and every `--color-*` reference resolves to an
// undefined value in the browser.
import './globals.css';

// Site chrome. The layout composes the header, the route output and the footer inside the session
// provider, in that order, so the header's controls sit above every page and the footer stays in
// the tab order after the page's own controls.
import { SessionProvider } from '@/components/layout/session-provider';
import { SiteFooter } from '@/components/layout/site-footer';
import { SiteHeader } from '@/components/layout/site-header';
import { authOptions } from '@/server/auth/auth-options';
import { getCurrentUser } from '@/server/auth/session';
import { getCart } from '@/server/cart/queries';

/** Props of the root layout: the matched route's rendered output arrives as `children`. */
export type RootLayoutProps = {
  children: ReactNode;
};

export const metadata: Metadata = {
  title: {
    default: 'Handmade Marketplace',
    template: '%s · Handmade Marketplace',
  },
  description:
    'A marketplace where independent makers sell handmade crafts and buyers check out securely with Stripe.',
  // Declared on the shell rather than through the app directory's file-based icon convention,
  // because only `metadata` reaches every document: the built-in not-found fallback renders no
  // file-collected metadata. The vector mark is the preferred icon where it is supported and the
  // multi-size ICO answers the browser's speculative /favicon.ico request, so neither can 404.
  icons: {
    icon: [
      { url: '/favicon.ico', type: 'image/x-icon', sizes: '16x16 32x32 48x48' },
      { url: '/icon.svg', type: 'image/svg+xml', sizes: 'any' },
    ],
  },
};

/**
 * Renders the document shell around every route: the session provider seeded with the server-read
 * session, the site header, the route's own output and the site footer.
 *
 * The layout stays a Server Component and resolves the header's three inputs itself, so the two
 * client modules it mounts fetch nothing: `session` seeds next-auth's client provider (no client
 * request and no signed-in flicker), and the cart count and shop flag reach the header as props
 * read through the domain modules — this layer reads no Prisma model directly.
 *
 * `{children}` is deliberately not wrapped in a `<main>` landmark: every page renders its own, so a
 * landmark here would nest one inside the other.
 */
export default async function RootLayout({ children }: RootLayoutProps): Promise<JSX.Element> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id ?? null;

  // Whether the viewer owns a shop is read from the `User` row rather than from the token: the
  // `jwt` callback copies the role claim once at sign-in, so a buyer who has just created a shop
  // would otherwise see no seller entry until their next sign-in, and a seller whose shop is gone
  // would keep seeing one. A guest has no row to read, so that query is skipped. `getCart` is
  // handed the owner already resolved above — a user id selects that user's cart and `null` the
  // guest cart named by the request cookie — so the cart read resolves no session of its own.
  const [viewer, cart] = await Promise.all([
    userId === null ? Promise.resolve(null) : getCurrentUser(),
    getCart(userId),
  ]);

  const hasShop = viewer !== null && viewer.shop !== null;

  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col bg-surface font-sans text-text">
        <SessionProvider session={session}>
          <SiteHeader cartCount={cart.itemCount} hasShop={hasShop} />
          {children}
          {/* The body is a flex column and this footer is its last child, so `mt-auto` hands the
              column's free space to the footer's top margin: a short page's footer sits at the
              bottom of the viewport instead of stopping mid-document with blank space beneath it. */}
          <SiteFooter className="mt-auto" />
        </SessionProvider>
      </body>
    </html>
  );
}
