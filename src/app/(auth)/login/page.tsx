/**
 * `/login` — the public Sign in route, and the page next-auth sends an unauthenticated visitor to
 * when the middleware stops them at a protected prefix (`/seller`, `/account`, `/checkout`,
 * `/admin`).
 *
 * The `(auth)` route group keeps the folder out of the URL, so this file serves `/login` exactly.
 * It is a Server Component that reads no session: an already signed-in visitor can still open the
 * page, and the redirect *to* here is the middleware's job, never this page's. The interactive
 * half — submitting credentials through next-auth, reporting the one generic failure message and
 * navigating to the post-sign-in destination — lives in the colocated client `LoginForm`.
 */
import type { Metadata } from 'next';
import Link from 'next/link';

import { LoginForm } from './login-form';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';

// The page reads the per-request `callbackUrl` query value, so it can never be prerendered: a
// static render would bake one visitor's post-sign-in destination into the shared HTML.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Sign in' };

/** Props of the `/login` route. Next 14 hands `searchParams` as a plain object, read synchronously. */
export type LoginPageProps = {
  searchParams: { callbackUrl?: string | string[] };
};

// ASCII control characters: C0 (U+0000–U+001F) and DEL (U+007F). The URL parser deletes every
// tab, line feed and carriage return before it parses, so a value carrying one means a different
// URL to `new URL` than it does to any text test of the string itself.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

// Stand-in origin a candidate is resolved against. It is only a yardstick: a value that starts
// with a single slash resolves as a path on whatever origin is the base, so one that stays on
// this origin stays on the real request origin too, and one that names another origin leaves
// this origin as well.
const CALLBACK_URL_BASE = 'http://callback-url.invalid';

/**
 * Accepts a `callbackUrl` only when it is a same-origin absolute path, so the navigation
 * `LoginForm` performs after a successful sign-in can never be aimed at another origin.
 *
 * Rejects protocol-relative targets (`//evil.example`), anything carrying a scheme
 * (`https://…`, `javascript:…`, `data:…`), backslash paths (`/\evil.example`, which browsers
 * normalise to `//evil.example`) and any value carrying a control character. That last test is
 * not redundant with the textual ones: the URL parser strips a tab, line feed or carriage return,
 * so `/\t/evil.example` passes every textual check and still resolves to `http://evil.example/`,
 * which the app router treats as an external location and hard-navigates to. Resolving the value
 * with the same parser and comparing the origin is the final verdict, catching whatever the
 * textual tests could still let through: a value resolving to another origin is refused. A
 * relative word with no leading slash (`account/orders`) fails too, because it resolves against
 * whatever path the visitor happens to be on.
 */
function isSafeCallbackUrl(value: string): boolean {
  if (
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    CONTROL_CHARACTERS.test(value) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)
  ) {
    return false;
  }

  try {
    return new URL(value, CALLBACK_URL_BASE).origin === CALLBACK_URL_BASE;
  } catch {
    // `new URL` throws only for a value it cannot parse at all, which is no destination to trust.
    return false;
  }
}

/**
 * Resolves the `callbackUrl` query value into a destination `LoginForm` may navigate to: the first
 * value when the parameter repeats, and `'/'` whenever the value is absent or fails
 * `isSafeCallbackUrl`. An accepted value is passed on unchanged — never trimmed, decoded or
 * rewritten, because a URL that needs adjusting before it is safe is not one this page accepts.
 */
function sanitiseCallbackUrl(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;

  if (!value || !isSafeCallbackUrl(value)) {
    return '/';
  }

  return value;
}

/**
 * Renders the sign-in page: the page heading, the sign-in card holding the credential form, and a
 * link to registration for a visitor with no account yet.
 *
 * The heading is the page's only level-one heading; `CardHeader` renders its title at level two
 * beneath it, which keeps the outline intact — page heading, then the card's section heading — and
 * gives the two headings distinct texts.
 */
export default function LoginPage({ searchParams }: LoginPageProps): JSX.Element {
  const safeCallbackUrl = sanitiseCallbackUrl(searchParams.callbackUrl);

  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold text-text">Sign in to your account</h1>
      <Card>
        <CardHeader title="Sign in" />
        <CardBody>
          <LoginForm callbackUrl={safeCallbackUrl} />
        </CardBody>
      </Card>
      {/* `asChild` renders the `Link` itself, so the registration target stays a real anchor with
          the button's visual treatment rather than a `<button>` nested inside a link. */}
      <Button asChild variant="ghost" className="w-full">
        <Link href="/register">Create an account</Link>
      </Button>
    </main>
  );
}
