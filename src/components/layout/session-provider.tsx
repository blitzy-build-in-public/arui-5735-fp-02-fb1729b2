'use client';

import type { ReactNode } from 'react';
import type { Session } from 'next-auth';
import { SessionProvider as NextAuthSessionProvider } from 'next-auth/react';

export type SessionProviderProps = { session: Session | null; children: ReactNode };

/**
 * Wraps next-auth's client SessionProvider so a Server Component root layout can seed it with the
 * server-resolved session. Derived module required by the chosen stack: next-auth's provider is a
 * client component while `src/app/layout.tsx` stays a Server Component, so this wrapper lets the
 * layout hand its session straight through with no client fetch and no signed-in flicker. It
 * renders no markup and carries no styles of its own, and imports nothing from the server domain:
 * the `Session` type comes from next-auth's global module augmentation, so the type-only import
 * keeps server code out of the client bundle.
 */
export function SessionProvider({ session, children }: SessionProviderProps) {
  return <NextAuthSessionProvider session={session}>{children}</NextAuthSessionProvider>;
}
