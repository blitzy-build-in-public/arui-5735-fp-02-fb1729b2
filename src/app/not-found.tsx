import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';

import { SearchBar } from '@/components/search/search-bar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

/** Document title for the 404 response; the root layout's `%s` template appends the site name. */
export const metadata: Metadata = {
  title: 'Page not found',
};

/**
 * App Router 404 route, rendered both when a URL matches no route and when a page calls
 * `notFound()` because the requested product or shop does not resolve.
 *
 * A Server Component with no props and no data access: a missing page needs no query, only the
 * message and two ways forward. `EmptyState` renders its title as a paragraph, so the heading is a
 * visually hidden `<h1>` that keeps one top-level heading on the document without repeating the
 * message on screen. The search form sits below the block so a visitor who mistyped a slug can
 * search the catalogue straight away, and both actions are links styled by `Button`, so they stay
 * keyboard-operable and carry the shared focus ring.
 */
export default function NotFound(): ReactElement {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-16">
      <h1 className="sr-only">Page not found</h1>
      <EmptyState
        title="Page not found"
        description="The page you were looking for has moved or never existed."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild>
              <Link href="/">Back to home</Link>
            </Button>
            <Button variant="secondary" asChild>
              <Link href="/search">Browse the catalogue</Link>
            </Button>
          </div>
        }
      />
      <SearchBar id="not-found-search" ariaLabel="Search the catalogue" />
    </main>
  );
}
