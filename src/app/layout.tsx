/**
 * App Router root layout: the single `<html>`/`<body>` shell every route renders inside.
 */
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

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
};

export default function RootLayout({ children }: RootLayoutProps): JSX.Element {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col bg-surface font-sans text-text">{children}</body>
    </html>
  );
}
