/**
 * Administration — user management: the paginated account list an administrator searches and the
 * two account mutations an administrator may make, suspension and role assignment.
 *
 * These three powers are the whole of this module's surface: an administrator opens or cancels no
 * order here, manages no category and deletes no account. The services authorize nothing — the
 * `requireAdmin` guard belongs to the server actions that delegate to them — and every statement
 * names its columns explicitly, so the stored password digest never enters this path, a result
 * object, a log line or a return value.
 */

import { Prisma, type Role } from '@prisma/client';
import type { ZodError } from 'zod';

import { DomainError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import {
  setUserRoleSchema,
  setUserSuspendedSchema,
  type SetUserRoleInput,
  type SetUserSuspendedInput,
} from '@/lib/validations/admin';
import { requireAdmin } from '@/server/auth/guards';

/** Accounts per page of the admin user list. */
const USERS_PAGE_SIZE = 20;

/**
 * The columns an admin user row renders, as an explicit allowlist rather than the whole row: the
 * password digest is not named here, so it cannot be selected, returned or logged.
 */
const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  suspendedAt: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

/** One account as the admin user list renders it; derived from the select so the two cannot drift. */
export type AdminUserListItem = Prisma.UserGetPayload<{ select: typeof ADMIN_USER_SELECT }>;

/**
 * One page of accounts with the figures the `Pagination` component renders. `pageCount` is never
 * below 1 — an empty directory still has one page — and `items` is empty for a page past the end
 * while `total` and `pageCount` still describe the whole match.
 */
export type AdminUserListResult = {
  items: AdminUserListItem[];
  total: number;
  page: number;
  pageCount: number;
};

/**
 * The outcome every admin server action returns as a serialisable discriminated union: field
 * errors a form can display against a control, a `message` for a refusal that has no field to
 * attach to — a `DomainError`, or a schema refusal zod reported at the root — or the value the
 * action produced.
 */
export type AdminActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; fieldErrors: Record<string, string[] | undefined>; message?: string };

/** The refusal member of {@link AdminActionResult}: what a refused admin action returns. */
type AdminActionRefusal = Extract<AdminActionResult<never>, { ok: false }>;

/**
 * Form-level sentence for a submission the strict schema refused because it carried a key these
 * actions do not consume. Written for the administrator and deliberately silent on the key's name
 * and the posted value, so neither is echoed back through the dialog.
 */
const UNRECOGNIZED_FIELD_MESSAGE =
  'This change was refused because it contained a field that user management does not accept. No change was made.';

/**
 * Form-level sentence for a submission that was not an account-management object at all — zod
 * reports a payload that is `null`, a string, an array or another non-object at the schema root,
 * where no field can carry the refusal and no posted field exists to name. Silent on what was
 * posted, as the sentence above is.
 */
const UNREADABLE_SUBMISSION_MESSAGE =
  'This change was refused because its submission could not be read. No change was made.';

/**
 * Turns a failed parse of the strict input schema into the refusal the admin actions return.
 *
 * Field errors carry the messages the dialog renders against its controls. zod reports an issue
 * with an empty path at form level instead: `unrecognized_keys` for a posted key the strict schema
 * does not consume, and a root `invalid_type` for a payload that is not an object at all, where no
 * field was posted. Neither has a field to attach to, so the refusal also carries the form-level
 * sentence that matches it — the field map alone would be empty and give the dialog nothing to
 * render — and neither sentence repeats the offending key or any posted value.
 */
function refusedInput(error: ZodError): AdminActionRefusal {
  const { fieldErrors } = error.flatten();
  const rootIssues = error.issues.filter((issue) => issue.path.length === 0);

  if (rootIssues.length === 0) {
    return { ok: false, fieldErrors };
  }

  const carriesUnconsumedKey = rootIssues.some((issue) => issue.code === 'unrecognized_keys');
  return {
    ok: false,
    fieldErrors,
    message: carriesUnconsumedKey ? UNRECOGNIZED_FIELD_MESSAGE : UNREADABLE_SUBMISSION_MESSAGE,
  };
}

/** True when Prisma refused an update because the target row does not exist (code `P2025`). */
function isRecordNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}

/** The stable code of a failed operation when the thrown value carries one; logged, never shown. */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code: unknown = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Coerces a caller-supplied page number to a positive integer. A missing, non-finite, fractional
 * or non-positive page becomes the first page, so a direct caller cannot produce a negative skip.
 */
function normalizePage(page: number | undefined): number {
  if (page === undefined || !Number.isFinite(page)) {
    return 1;
  }
  const wholePage = Math.trunc(page);
  return wholePage >= 1 ? wholePage : 1;
}

/**
 * Composes the `User` predicate the admin list runs. A blank or absent search narrows nothing; a
 * present one matches an address or a display name, case-insensitively, as a bound parameter.
 */
function buildUsersWhere(search: string | undefined): Prisma.UserWhereInput {
  const term = search?.trim();
  if (!term) {
    return {};
  }
  return {
    OR: [
      { email: { contains: term, mode: 'insensitive' } },
      { name: { contains: term, mode: 'insensitive' } },
    ],
  };
}

/**
 * Lists one page of accounts for the admin user list, newest first, optionally narrowed by a term
 * matched against an address or a display name.
 *
 * The page and its count are read in one batch transaction, so `total` and `pageCount` describe
 * exactly the rows the caller receives. The ordering ends with the unique `id` because offset
 * pagination over a non-unique sort key can repeat or skip a row when two accounts share a
 * creation instant.
 *
 * @param params.search text matched against `email` or `name`; blank or absent means no filter.
 * @param params.page 1-based page number; anything unusable resolves to the first page.
 */
export async function listUsers(params: {
  search?: string;
  page?: number;
}): Promise<AdminUserListResult> {
  const where = buildUsersWhere(params.search);
  const page = normalizePage(params.page);

  // One batch on one connection: a separate count could see rows the page did not, leaving the
  // pager offering a page that no longer exists.
  const [items, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      select: ADMIN_USER_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * USERS_PAGE_SIZE,
      take: USERS_PAGE_SIZE,
    }),
    prisma.user.count({ where }),
  ]);

  return { items, total, page, pageCount: Math.max(1, Math.ceil(total / USERS_PAGE_SIZE)) };
}

/**
 * Sets an account's suspension state — `true` stamps `suspendedAt` with now, `false` clears it —
 * and returns the updated row.
 *
 * Set rather than toggle, so a retried submission cannot flip the account back to its previous
 * state. The guard layer reads the same column on every call, so a suspension takes effect on the
 * account's next request rather than at its next sign-in.
 *
 * @throws {DomainError} code `USER_NOT_FOUND` when no account carries that id.
 */
export async function setUserSuspended(
  userId: string,
  suspended: boolean,
  adminId: string,
): Promise<AdminUserListItem> {
  try {
    const user = await prisma.user.update({
      where: { id: userId },
      data: { suspendedAt: suspended ? new Date() : null },
      select: ADMIN_USER_SELECT,
    });

    // Identifiers only: an account's address is personal data, and a log line is not scoped to the
    // administrator who caused the change.
    console.info('admin user suspension updated', {
      operation: 'setUserSuspended',
      adminId,
      userId,
      suspended,
    });

    return user;
  } catch (error) {
    if (isRecordNotFound(error)) {
      // `P2025` is the absence of the row, not a server fault: a stale admin table is a refusal the
      // administrator can act on, so it becomes a domain error rather than a 500.
      throw new DomainError('USER_NOT_FOUND', 'That account no longer exists.', { cause: error });
    }
    throw error;
  }
}

/**
 * Assigns an account's role — `BUYER`, `SELLER` or `ADMIN` — and returns the updated row.
 *
 * `requireAdmin` re-reads the caller's own row, so a demoted administrator loses access at its
 * next call; a role assigned here is likewise effective on the account's next request rather than
 * at its next sign-in.
 *
 * @throws {DomainError} code `USER_NOT_FOUND` when no account carries that id.
 */
export async function setUserRole(
  userId: string,
  role: Role,
  adminId: string,
): Promise<AdminUserListItem> {
  try {
    const user = await prisma.user.update({
      where: { id: userId },
      data: { role },
      select: ADMIN_USER_SELECT,
    });

    console.info('admin user role updated', {
      operation: 'setUserRole',
      adminId,
      userId,
      role,
    });

    return user;
  } catch (error) {
    if (isRecordNotFound(error)) {
      throw new DomainError('USER_NOT_FOUND', 'That account no longer exists.', { cause: error });
    }
    throw error;
  }
}

/**
 * Sets an account's suspension state from the admin user list.
 *
 * Input is parsed with the strict schema the form is built against, so a posted `suspended` value
 * that is not a real boolean is refused instead of coerced — `z.coerce.boolean()` would read the
 * string `'false'` as true and suspend the account. Any posted key the schema does not consume is
 * a refusal too, which keeps card-shaped keys out of every administrative boundary. A refusal zod
 * reports at the schema root — an unconsumed key, or a payload that is not an object at all —
 * carries a form-level sentence on `message` beside the empty field map, so the dialog has
 * something to render for a refusal that has no field to attach to.
 *
 * The `'use server'` directive is inline rather than file-level: a top-of-file directive would
 * publish `listUsers`, `setUserSuspended` and `setUserRole` as POST endpoints, and those are
 * server-only services. `requireAdmin` runs outside the `DomainError` catch below because a guard
 * refusal is a redirect thrown by Next, which must reach the router rather than come back to the
 * form as a field error.
 */
export async function setUserSuspendedAction(
  input: unknown,
): Promise<AdminActionResult<AdminUserListItem>> {
  'use server';

  const parsed = setUserSuspendedSchema.safeParse(input);
  if (!parsed.success) {
    return refusedInput(parsed.error);
  }

  const admin = await requireAdmin();
  const { userId, suspended }: SetUserSuspendedInput = parsed.data;

  try {
    const user = await setUserSuspended(userId, suspended, admin.id);
    return { ok: true, data: user };
  } catch (error) {
    if (error instanceof DomainError) {
      return { ok: false, fieldErrors: {}, message: error.message };
    }

    // Identifiers and the failure code only: a posted payload, a session token or an account's
    // address never reaches a log line.
    console.error('setUserSuspendedAction failed', {
      operation: 'setUserSuspended',
      adminId: admin.id,
      userId,
      code: errorCode(error),
    });
    throw error;
  }
}

/**
 * Assigns an account's role from the admin user list, under the same boundary discipline as
 * `setUserSuspendedAction`: the strict role schema decides the literal union first, the guard
 * resolves the caller next, and only then is the role written. A guard refusal is a redirect and
 * propagates untouched; a `DomainError` comes back as a message the form can render, and so does
 * a schema refusal at the root — an unconsumed key or a non-object payload — through the same
 * form-level sentence `setUserSuspendedAction` returns.
 */
export async function setUserRoleAction(
  input: unknown,
): Promise<AdminActionResult<AdminUserListItem>> {
  'use server';

  const parsed = setUserRoleSchema.safeParse(input);
  if (!parsed.success) {
    return refusedInput(parsed.error);
  }

  const admin = await requireAdmin();
  // The schema's literal union and the Prisma `Role` enum hold the same three members, so the
  // parsed value is assignable without a cast; a role the schema one day admits that the enum does
  // not would fail to compile right here rather than at the database write.
  const { userId, role }: SetUserRoleInput = parsed.data;

  try {
    const user = await setUserRole(userId, role, admin.id);
    return { ok: true, data: user };
  } catch (error) {
    if (error instanceof DomainError) {
      return { ok: false, fieldErrors: {}, message: error.message };
    }

    console.error('setUserRoleAction failed', {
      operation: 'setUserRole',
      adminId: admin.id,
      userId,
      role,
      code: errorCode(error),
    });
    throw error;
  }
}
