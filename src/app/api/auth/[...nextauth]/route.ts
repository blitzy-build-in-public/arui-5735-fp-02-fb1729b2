import NextAuth from 'next-auth';
import { authOptions } from '@/server/auth/auth-options';

/** NextAuth's catch-all handler serving sign-in, sign-out, session and CSRF for the App Router. */
const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };
