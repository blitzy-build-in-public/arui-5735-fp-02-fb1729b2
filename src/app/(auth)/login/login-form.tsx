'use client';

import { useState, useTransition } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { signIn } from 'next-auth/react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { loginSchema } from '@/lib/validations/auth';

/** Props for the credential sign-in form: the already-sanitised same-origin path to land on after success. */
export type LoginFormProps = {
  callbackUrl: string;
};

/**
 * The single message every sign-in failure shows — unknown email, wrong password and a suspended
 * account alike — so the form never reveals which accounts exist.
 */
const GENERIC_AUTH_ERROR = 'Email or password is incorrect';

/** Field-level messages keyed by the input that produced them, as `loginSchema` flattens them. */
type LoginFieldErrors = {
  email?: string[];
  password?: string[];
};

/**
 * Signs in a visitor with email and password and returns them to the sanitised callbackUrl.
 *
 * The form is a client component because `signIn` runs in the browser: it posts the credentials to
 * `/api/auth/callback/credentials` and sets the session cookie. Shape validation runs first against
 * `loginSchema` — the same contract the server holds — so a malformed value never reaches the
 * network, while every rejection from the credentials provider collapses into one generic message.
 */
export function LoginForm({ callbackUrl }: LoginFormProps) {
  const router = useRouter();
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // React 18's `startTransition` does not keep `isPending` true across an awaited promise, so the
  // in-flight flag carries the button's busy state for the whole request; `isPending` still covers
  // the transition itself.
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }
    setFormError(null);
    setFieldErrors({});

    const data = new FormData(event.currentTarget);
    const emailValue = data.get('email');
    const passwordValue = data.get('password');
    const email = typeof emailValue === 'string' ? emailValue : '';
    const password = typeof passwordValue === 'string' ? passwordValue : '';

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setFieldErrors(parsed.error.flatten().fieldErrors);
      return;
    }

    setIsSubmitting(true);
    startTransition(async () => {
      try {
        const result = await signIn('credentials', {
          email: parsed.data.email,
          password: parsed.data.password,
          callbackUrl,
          redirect: false,
        });
        if (!result || result.error) {
          setFormError(GENERIC_AUTH_ERROR);
          return;
        }
        router.push(callbackUrl);
        router.refresh();
      } catch {
        setFormError(GENERIC_AUTH_ERROR);
      } finally {
        setIsSubmitting(false);
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
      <Input
        id="login-email"
        name="email"
        type="email"
        autoComplete="email"
        label="Email"
        required
        error={fieldErrors.email?.[0]}
      />
      <Input
        id="login-password"
        name="password"
        type="password"
        autoComplete="current-password"
        label="Password"
        required
        error={fieldErrors.password?.[0]}
      />
      {formError ? <Alert tone="danger">{formError}</Alert> : null}
      <Button type="submit" isLoading={isPending || isSubmitting} className="w-full">
        Sign in
      </Button>
      <p className="text-sm text-text-muted">
        New here?{' '}
        <Link
          href="/register"
          className="font-medium text-brand-700 underline-offset-2 hover:underline"
        >
          Register
        </Link>
      </p>
    </form>
  );
}
