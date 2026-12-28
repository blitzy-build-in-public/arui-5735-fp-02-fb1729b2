import type { DefaultSession, NextAuthOptions, Session, User } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import type { Role } from '@prisma/client';
import CredentialsProvider from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';

import { env } from '@/lib/env';
import { prisma } from '@/lib/prisma';
import { loginSchema } from '@/lib/validations/auth';

// The session, the signed-in user object and the token each carry the account id and role.
// Declared here rather than in a separate types file because this is the module that issues
// them, so every `session.user.role` read across the app is typed by the contract its writer
// defines. `Role` is Prisma's generated union, so the claims cannot drift from the column.
declare module 'next-auth' {
  interface Session {
    user: { id: string; role: Role } & DefaultSession['user'];
  }

  interface User {
    id: string;
    role: Role;
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id: string;
    role: Role;
  }
}

/**
 * Credentials sign-in for the marketplace's own accounts. Every rejection — unknown email,
 * wrong password, suspended account, malformed submission — returns `null` so next-auth raises
 * the one generic `CredentialsSignin` error the login page renders, which keeps the form from
 * telling an attacker whether an address is registered or an account is suspended.
 */
/**
 * Transport fields next-auth adds to the credentials callback POST body beside the credentials
 * themselves. next-auth hands `authorize` that whole body, so these arrive on every real sign-in
 * and are stripped before the parse below: they belong to next-auth's request envelope, never to
 * the credential contract. next-auth verifies `csrfToken` before `authorize` runs, so dropping it
 * costs no protection, and any *other* key a caller adds — a card-shaped field, say — is still
 * refused by the strict schema.
 */
const NEXT_AUTH_TRANSPORT_FIELDS: ReadonlySet<string> = new Set([
  'csrfToken',
  'callbackUrl',
  'redirect',
  'json',
]);

/** Narrows the callback body to the keys that can be credentials by dropping next-auth's own fields. */
function credentialFields(
  credentials: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!credentials || typeof credentials !== 'object') return credentials;

  return Object.fromEntries(
    Object.entries(credentials).filter(([key]) => !NEXT_AUTH_TRANSPORT_FIELDS.has(key)),
  );
}

const credentialsProvider = CredentialsProvider({
  name: 'Credentials',
  // Only these two fields are declared: next-auth passes the request body through the
  // credential map, so a field absent here is never read and no payment detail can be posted here.
  credentials: {
    email: { type: 'email' },
    password: { type: 'password' },
  },
  async authorize(
    credentials: Record<'email' | 'password', string> | undefined,
  ): Promise<User | null> {
    // The schema is strict and its email field trims and lowercases, so this single parse
    // rejects missing fields, non-strings, malformed addresses and any extra posted key beyond
    // the next-auth transport fields removed above.
    const parsed = loginSchema.safeParse(credentialFields(credentials));
    if (!parsed.success) return null;

    // The only read of the stored password digest outside the registration write. An explicit
    // `select` rather than a whole-row findUnique keeps every other column out of the auth path.
    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        passwordHash: true,
        suspendedAt: true,
      },
    });

    if (!user) return null;

    // A suspension is checked here as well as in the guards: the account must not be able to
    // obtain a fresh session token at all, while guards refuse the ones already issued.
    if (user.suspendedAt) return null;

    const passwordMatches = await bcrypt.compare(parsed.data.password, user.passwordHash);
    if (!passwordMatches) return null;

    return { id: user.id, email: user.email, name: user.name, role: user.role };
  },
});

/**
 * The single next-auth configuration of the application: JWT sessions signed with
 * `NEXTAUTH_SECRET`, credentials sign-in against the `User` table, and the `id`/`role` claims
 * copied onto the session. Deliberately stateless — no session table exists and middleware's
 * `withAuth` supports the JWT strategy only — and the guards re-read the `User` row on every
 * call, so the role carried in the token is a display claim, never an authorization decision.
 */
export const authOptions: NextAuthOptions = {
  session: { strategy: 'jwt' },
  // Repeated as a literal in `src/middleware.ts`, which must not import this module: it loads
  // Prisma, whose native query engine cannot run on middleware's Edge runtime.
  pages: { signIn: '/login' },
  secret: env.NEXTAUTH_SECRET,
  providers: [credentialsProvider],
  callbacks: {
    // Runs on sign-in with `user` populated and on every later decode without it, so the claims
    // are lifted once and subsequent requests need no database round trip. `id` and `role` sit
    // on `User` by the augmentation above, which `AdapterUser` extends as well.
    async jwt({ token, user }: { token: JWT; user?: User }): Promise<JWT> {
      if (user) {
        token.id = user.id;
        token.role = user.role;
      }

      return token;
    },
    // `role` here is advisory for rendering only: `requireSeller` and `requireAdmin` read the
    // `User` row fresh, because a claim frozen into a token would keep a demoted admin
    // authorized until the token expired.
    async session({ session, token }: { session: Session; token: JWT }): Promise<Session> {
      if (session.user) {
        session.user.id = token.id;
        session.user.role = token.role;
      }

      return session;
    },
  },
};
