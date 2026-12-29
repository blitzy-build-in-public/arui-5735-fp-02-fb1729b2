/**
 * `/register` — the public Create an account route.
 *
 * The `(auth)` route group keeps the folder out of the URL, so this file serves `/register` exactly.
 * It is a Server Component that reads no session and no data: an already signed-in visitor can
 * still open the page, and this route creates a buyer account without requiring one.
 *
 * `registerAction` is imported here and passed down to the client `RegisterForm` as a prop rather
 * than imported there: its `'use server'` directive is inline, and Next.js refuses to compile an
 * inline Server Action into a Client Component's module graph, so the Server Component is the one
 * that holds the action reference.
 *
 * Card data has no place here: payment details exist only in the Stripe Payment Element on
 * `/checkout`.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';

import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { RegisterForm } from './register-form';
import { registerAction } from '@/server/auth/session';

// A Dynamic Server Component, as the auth routes are specified to be. The page reads no
// per-request input today, so the framework would otherwise prerender it at build time; opting out
// explicitly keeps the rendering strategy stated by the file rather than inferred from whether the
// page happens to read a request value.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Create an account' };

/**
 * Renders the registration page: the page heading and intro, the account-details card holding the
 * registration form, and a link to sign-in for a visitor who already has an account.
 *
 * The heading is the page's only level-one heading; `CardHeader` renders its title at level two
 * beneath it, which keeps the outline intact — page heading, then the card's section heading — and
 * gives the two headings distinct texts. The root layout renders no `<main>` landmark, so this page
 * renders its own.
 */
export default function RegisterPage(): ReactElement {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-6 px-4 py-10">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold text-text">Create an account</h1>
        <p className="text-base text-text-muted">
          Create an account to check out, track orders and keep a wishlist.
        </p>
      </div>
      <Card>
        <CardHeader title="Account details" />
        <CardBody>
          <RegisterForm registerAction={registerAction} />
        </CardBody>
      </Card>
      <p className="text-sm text-text-muted">
        Already have an account?{' '}
        <Link
          href="/login"
          className="font-medium text-brand-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2"
        >
          Sign in
        </Link>
      </p>
    </main>
  );
}
