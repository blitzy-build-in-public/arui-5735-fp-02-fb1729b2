/**
 * App Router root layout: the single `<html>`/`<body>` shell every route renders inside.
 */
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// The design tokens: `tailwind.config.ts` wraps every colour token around the
// `--color-*` custom properties declared in `globals.css`, and Next.js serves a
// global stylesheet only when the root layout imports it — without this import the
// theme compiles to nothing and every `--color-*` reference resolves to an
// undefined value in the browser.
import './globals.css';

// Site chrome: the footer is a Server Component with no session dependency, so the layout composes
// it directly and stays a Server Component itself. Its position after `{children}` inside the
// body's `flex min-h-screen flex-col` column puts it in the tab order after the page's controls.
import { SiteFooter } from '@/components/layout/site-footer';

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

export default function RootLayout({ children }: RootLayoutProps): JSX.Element {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col bg-surface font-sans text-text">
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
