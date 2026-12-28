import { z } from 'zod';

/** Email field shared by the auth forms: trimmed and lowercased to one canonical form. */
export const emailSchema = z
  .string()
  .trim()
  .email()
  .transform((value) => value.toLowerCase());

/**
 * Account password: 8 characters minimum, never trimmed or lowercased, so the typed value is
 * what gets hashed.
 */
export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(255, 'Password is too long');

/**
 * Registration contract for `registerAction`: email, name, password. Strict, so a field the
 * action does not consume - a confirm-password control or a card detail - is an error rather
 * than silently stripped.
 */
export const registerSchema = z
  .object({
    email: emailSchema,
    name: z.string().trim().min(1, 'Enter your name').max(80),
    password: passwordSchema,
  })
  .strict();

/**
 * Sign-in contract for the credentials form. Strict like registration, and without the 8 character
 * minimum of `passwordSchema`: a wrong or legacy password is refused by authentication, not by
 * shape validation, so only a non-empty value is required here.
 */
export const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, 'Enter your password'),
  })
  .strict();

/** Validated input of `registerAction`. */
export type RegisterInput = z.infer<typeof registerSchema>;

/** Validated input of the credentials sign-in flow. */
export type LoginInput = z.infer<typeof loginSchema>;
