import { z } from 'zod';

/**
 * Administration input contracts shared by the admin forms and the server
 * actions that parse them, so the client and the action agree on one shape
 * (validation at the boundary, once).
 *
 * Every schema is strict: an unknown key is a field error rather than a
 * silently stripped one, which keeps card-shaped keys such as `cardNumber`
 * out of every administrative boundary as well as the payment ones.
 */

/** Platform commission in basis points for `updatePlatformFeeAction`; 0–5000 inclusive (1500 = 15.00%). */
export const platformFeeSchema = z
  .object({
    // The fee form submits the field as text, so a digit string is accepted and parsed. A blank or null value is
    // rejected instead of coerced, because Number('') === 0 would silently set the commission to 0.00%.
    bps: z
      .union([z.number().int(), z.string().trim().regex(/^\d+$/)])
      .transform((value) => (typeof value === 'number' ? value : Number(value)))
      .pipe(
        z
          .number()
          .int()
          .min(0, 'Commission must be between 0 and 5000 basis points')
          .max(5000, 'Commission must be between 0 and 5000 basis points'),
      ),
  })
  .strict();

/** Input for `updatePlatformFeeAction`. */
export type PlatformFeeInput = z.infer<typeof platformFeeSchema>;

/** Suspension toggle for `setUserSuspendedAction`. */
export const setUserSuspendedSchema = z
  .object({
    userId: z.string().min(1),
    // Deliberately not z.coerce.boolean(): coercion would read the string 'false' as true and suspend the account.
    suspended: z.boolean(),
  })
  .strict();

/** Input for `setUserSuspendedAction`. */
export type SetUserSuspendedInput = z.infer<typeof setUserSuspendedSchema>;

/** Role assignment for `setUserRoleAction`; the literals mirror the Prisma `Role` enum without importing it. */
export const setUserRoleSchema = z
  .object({
    userId: z.string().min(1),
    role: z.enum(['BUYER', 'SELLER', 'ADMIN']),
  })
  .strict();

/** Input for `setUserRoleAction`. */
export type SetUserRoleInput = z.infer<typeof setUserRoleSchema>;

/**
 * Admin decision for `resolveDisputeAction`. Resolution is all-or-nothing per
 * shop order — a full refund of that shop order's item subtotal plus its
 * shipping, or nothing — so there is no amount to supply.
 */
export const resolveDisputeSchema = z
  .object({
    disputeId: z.string().min(1),
    outcome: z.enum(['REFUND', 'REJECT']),
    // A note is always recorded, so the contract requires one; it is trimmed before the length is measured.
    note: z.string().trim().min(1, 'Add a short resolution note').max(1000),
  })
  .strict();

/**
 * Input for `resolveDisputeAction`. The dispute service maps `REFUND` to
 * `DisputeStatus.REFUNDED` and `REJECT` to `DisputeStatus.REJECTED`, and only
 * ever from `DisputeStatus.OPEN`.
 */
export type ResolveDisputeInput = z.infer<typeof resolveDisputeSchema>;
