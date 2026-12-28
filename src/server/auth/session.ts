import { getServerSession } from 'next-auth/next';
import bcrypt from 'bcryptjs';
import { Prisma, type Role } from '@prisma/client';

import { authOptions } from '@/server/auth/auth-options';
import { prisma } from '@/lib/prisma';
import { registerSchema, type RegisterInput } from '@/lib/validations/auth';

/**
 * What a page may render about the signed-in account, re-read from the `User` row on every
 * call. `passwordHash` is absent by construction: the query that fills this type selects the
 * columns it names and never the digest.
 */
export type CurrentUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  suspendedAt: Date | null;
  shop: {
    id: string;
    slug: string;
    name: string;
    stripeChargesEnabled: boolean;
    stripePayoutsEnabled: boolean;
  } | null;
};

/**
 * Reads the signed-in account for display — the header's account menu, a seller layout
 * deciding whether the caller already has a shop — and returns `null` when there is no valid
 * session or the account it names no longer exists.
 *
 * This is not an authorization check. Every protected page and every mutation resolves the
 * caller through the guards in `@/server/auth/guards`, which re-read the row and refuse a
 * suspended account; a suspended user is returned here with `suspendedAt` populated so the
 * header still shows who is signed in.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const session = await getServerSession(authOptions);
  const userId: string | undefined = session?.user?.id;

  if (!userId) return null;

  // The returned shape is annotated with `CurrentUser`, so a column added to one side and not
  // the other fails the type check. An explicit `select` (never `include`) keeps `passwordHash`
  // out of the display path entirely.
  const user: CurrentUser | null = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      suspendedAt: true,
      shop: {
        select: {
          id: true,
          slug: true,
          name: true,
          stripeChargesEnabled: true,
          stripePayoutsEnabled: true,
        },
      },
    },
  });

  return user ?? null;
}

/** Field-keyed messages the registration form renders beside the input that produced them. */
export type RegisterFieldErrors = Partial<Record<'email' | 'name' | 'password', string[]>>;

/**
 * Form-level sentence for a submission the strict schema refused because it carried a key the
 * action does not consume. Written for the visitor and deliberately silent on the key's name and
 * the posted value, so neither is echoed back through the form.
 */
const UNRECOGNIZED_FIELD_MESSAGE =
  'This form was refused because it contained a field that registration does not accept. No account was created.';

/**
 * Outcome of `registerAction`: either the field errors a form can display, or the sign-in
 * path to navigate to. `message` accompanies a refusal that has no field to attach to — a posted
 * key the strict schema does not consume is reported by zod at form level, leaving the field map
 * empty — so the caller can tell that refusal apart from an unexpected failure; it is absent
 * whenever the rejection is field-level. The success value carries that literal path and nothing
 * about the new account — no id, no hash, no echo of the submitted credentials.
 */
export type RegisterActionResult =
  | { ok: true; redirectTo: '/login' }
  | { ok: false; fieldErrors: RegisterFieldErrors; message?: string };

/**
 * Creates a buyer account from the registration form. Unauthenticated by design — an account
 * cannot require an account — and validated at the boundary by the same strict schema the form
 * uses, so any posted key the action does not consume (a card field included) is rejected
 * rather than silently stripped.
 *
 * Its `'use server'` directive is inline rather than file-level: a top-of-file directive would
 * publish every export as a POST endpoint, `getCurrentUser` included, and that one is a read.
 * Next.js forbids an inline action in the client graph, so the registration page imports this in
 * a Server Component and passes it down to the client form as a prop.
 *
 * Navigation is left to the caller: the form reads `redirectTo` from the result, which keeps a
 * server action's response a serialisable discriminated union instead of a thrown redirect.
 */
export async function registerAction(input: RegisterInput): Promise<RegisterActionResult> {
  'use server';

  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) {
    const { fieldErrors, formErrors } = parsed.error.flatten();

    // zod reports an unconsumed key at form level rather than against a field, so a strict
    // refusal alone would return an empty field map; the sentence gives a form something to
    // render and keeps that refusal distinct from a field-level rejection, while the offending
    // key and any posted value stay out of the result.
    if (formErrors.length > 0) {
      return {
        ok: false,
        fieldErrors: fieldErrors as RegisterFieldErrors,
        message: UNRECOGNIZED_FIELD_MESSAGE,
      };
    }

    return { ok: false, fieldErrors: fieldErrors as RegisterFieldErrors };
  }

  const { email, name, password } = parsed.data;

  // Checked before hashing so a duplicate address costs no bcrypt rounds. The unique index on
  // `User.email` remains the race backstop for two submissions passing this check at once.
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    return { ok: false, fieldErrors: { email: ['An account with this email already exists.'] } };
  }

  // Cost 10 is the floor the plan sets for the digest; the hash is written below and never read
  // back, logged or returned.
  const passwordHash = await bcrypt.hash(password, 10);

  try {
    await prisma.user.create({
      data: { email, name, passwordHash, role: 'BUYER' },
      select: { id: true },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return { ok: false, fieldErrors: { email: ['An account with this email already exists.'] } };
    }

    // Only the duplicate-address failure is a user-facing message; anything else propagates so
    // the route error boundary logs it rather than reporting a cause the action cannot know.
    throw error;
  }

  return { ok: true, redirectTo: '/login' };
}
