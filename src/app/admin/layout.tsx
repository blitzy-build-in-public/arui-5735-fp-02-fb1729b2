/**
 * `/admin/**` shell: the admin section's navigation landmark plus the single `<main>` landmark
 * every admin route renders inside. The root layout supplies the site header, the footer and the
 * session provider, so this layout adds no header or footer of its own.
 *
 * Because `<main>` is owned here, an admin page renders its content inside a `<div>` or a
 * fragment and adds no second `<main>`, `<header>` or `<footer>`. Each admin page also owns its
 * `<h1>` page heading: the shell renders none.
 */
import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';

import { AdminNav } from '@/components/layout/admin-nav';
import { getCurrentUser } from '@/server/auth/session';

// The shell re-reads the account on every request, so it must never be prerendered into shared
// HTML that would carry one administrator's navigation to the next visitor.
export const dynamic = 'force-dynamic';

/** Props of the admin layout: the matched admin route's rendered output arrives as `children`. */
export type AdminLayoutProps = {
  children: ReactNode;
};

/** Renders the admin navigation above the admin route's content for an administrator only. */
export default async function AdminLayout({ children }: AdminLayoutProps): Promise<JSX.Element> {
  const user = await getCurrentUser();

  // No session, or a session naming an account that no longer exists: signing in is the way on.
  if (!user) redirect('/login');

  // Navigation convenience only: `requireAdmin()` inside each admin page and inside each admin
  // action is the authoritative check, re-reading the account row on every call. Sending a
  // non-administrator home here spares them a refusal wrapped in the admin navigation; it is not
  // the boundary, and a demoted or suspended account is still refused where it counts.
  if (user.role !== 'ADMIN') redirect('/');

  return (
    <>
      <div className="mx-auto max-w-6xl px-4 pt-6">
        <AdminNav />
      </div>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </>
  );
}
