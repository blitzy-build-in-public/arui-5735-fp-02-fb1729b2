/**
 * Optimistic route gating for the four protected prefixes: a visitor with no session token is
 * redirected to this application's own `/login`, and one that has a token is passed through.
 *
 * It is deliberately not an authorization boundary. Next.js 14 middleware runs on the Edge
 * runtime, where Prisma's native query engine cannot load, so nothing here can read a `User` row
 * and no role, suspension or ownership claim is inspected. Every protected page and Server Action
 * re-decides all of that in `src/server/auth/guards.ts`.
 */
import { withAuth } from 'next-auth/middleware';
import { NextResponse } from 'next/server';

/**
 * What `withAuth` invokes once a token is present. It reads no header, cookie or URL and rewrites
 * nothing, so the page behind the matcher owns every decision past "a session token exists".
 */
function passThrough(): NextResponse {
  return NextResponse.next();
}

export default withAuth(passThrough, {
  // Must stay the identical literal `src/server/auth/auth-options.ts` declares as `pages.signIn`,
  // so this redirect and next-auth's own pages name one URL; repeated here rather than imported
  // because that module loads Prisma. Left unset it would be next-auth's default
  // `/api/auth/signin`, which this application never renders. No `authorized` callback is set:
  // `withAuth`'s default — a token exists — is the whole check wanted here, and a role claim read
  // from that token would be stale between refreshes.
  pages: { signIn: '/login' },
});

// Only the four protected prefixes are matched, so public routes pay for no token decode and
// `/api/**` stays untouched: the Stripe webhook is authenticated by its signature and the upload
// signature endpoint by `requireSeller()`, and a redirect at either would break both.
export const config = {
  matcher: ['/seller/:path*', '/admin/:path*', '/account/:path*', '/checkout/:path*'],
};
