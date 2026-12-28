'use client';

// The registration form — the client leaf of `/register`. It owns the submit handler that checks
// the three fields against `registerSchema` before the action is called, so a malformed value
// never reaches the network, and it renders what the action returns: a field message beside the
// input that produced it, or the action's own sentence for a refusal with no field to attach to.
//
// `registerAction` arrives as a prop rather than an import: it is declared with an inline
// `'use server'` directive beside the non-action `getCurrentUser` in `src/server/auth/session.ts`,
// and Next.js refuses to compile an inline Server Action into a Client Component's module graph.
// The `/register` Server Component imports the action and passes it down. Card data has no place
// here: payment details exist only in the Stripe Payment Element on `/checkout`.

import { useState, useTransition } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { useRouter } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { registerSchema } from '@/lib/validations/auth';
import type { RegisterInput } from '@/lib/validations/auth';
import type { RegisterActionResult, RegisterFieldErrors } from '@/server/auth/session';

/**
 * A registration action: the validated input in, the outcome to render out. `registerAction` in
 * `@/server/auth/session` satisfies it.
 */
export type RegisterFormAction = (input: RegisterInput) => Promise<RegisterActionResult>;

/**
 * Props of {@link RegisterForm}: the registration Server Action, handed down by the `/register`
 * Server Component because Next.js will not compile an inline `'use server'` action into a Client
 * Component's module graph.
 */
export type RegisterFormProps = {
  registerAction: RegisterFormAction;
};

/**
 * Copy for a failure the form can attribute to neither a field nor the action's own sentence — a
 * rejected request, a connection drop, a refusal with nothing to say. Never a stack trace and
 * never the server's internal error text.
 */
const FORM_ERROR_MESSAGE = 'Something went wrong. Please try again.';

/**
 * Registration form: collects name, email and password and calls the `registerAction` it is given.
 *
 * The inputs are uncontrolled, so a refusal re-renders the messages without clearing what the
 * visitor typed. `isSubmitting` carries the button's busy state across the awaited action because
 * React 18's `isPending` only covers the synchronous part of a transition; `isPending` still
 * covers the transition itself.
 */
export function RegisterForm({ registerAction }: RegisterFormProps): ReactElement {
  const router = useRouter();
  const [fieldErrors, setFieldErrors] = useState<RegisterFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    // The Button is disabled while loading, but Enter can still post the form a second time.
    if (isSubmitting) {
      return;
    }
    setFormError(null);

    const data = new FormData(event.currentTarget);
    const readValue = (key: string): string => {
      const value = data.get(key);
      return typeof value === 'string' ? value : '';
    };

    const parsed = registerSchema.safeParse({
      name: readValue('name'),
      email: readValue('email'),
      password: readValue('password'),
    });

    if (!parsed.success) {
      // A shape failure is answered in the browser: the action is never called on a payload it
      // would only reject again.
      setFieldErrors(parsed.error.flatten().fieldErrors);
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);

    // React 18 types the callback as returning nothing, so the request runs inside a synchronous
    // callback rather than as the callback itself.
    startTransition(() => {
      void (async () => {
        try {
          // Exactly the three keys the strict schema consumes: an extra key — a confirmation
          // password, a role, a card detail — is a schema error, not a silently dropped field.
          const result = await registerAction({
            name: parsed.data.name,
            email: parsed.data.email,
            password: parsed.data.password,
          });

          if (!result.ok) {
            setFieldErrors(result.fieldErrors);
            const hasFieldError = Object.values(result.fieldErrors).some(
              (messages) => Array.isArray(messages) && messages.length > 0,
            );
            // A refusal whose cause has no field to sit beside — a key the schema does not
            // consume, a submission that could not be read — carries its own sentence in
            // `message`, and that sentence is what the visitor is shown. A refusal with a field
            // message and no sentence renders on the field alone; one with neither falls back to
            // generic copy rather than showing nothing.
            setFormError(result.message ?? (hasFieldError ? null : FORM_ERROR_MESSAGE));
            return;
          }

          router.push(result.redirectTo || '/login');
        } catch {
          // Anything the action throws arrives here; the visitor gets generic copy rather than a
          // cause only the server can know.
          setFieldErrors({});
          setFormError(FORM_ERROR_MESSAGE);
        } finally {
          setIsSubmitting(false);
        }
      })();
    });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
      {formError ? (
        <Alert tone="danger" title="Could not create your account">
          {formError}
        </Alert>
      ) : null}
      <Input
        id="register-name"
        name="name"
        type="text"
        autoComplete="name"
        label="Name"
        required
        error={fieldErrors.name?.[0]}
      />
      <Input
        id="register-email"
        name="email"
        type="email"
        autoComplete="email"
        label="Email"
        required
        error={fieldErrors.email?.[0]}
      />
      <Input
        id="register-password"
        name="password"
        type="password"
        autoComplete="new-password"
        label="Password"
        hint="At least 8 characters"
        required
        error={fieldErrors.password?.[0]}
      />
      <Button type="submit" isLoading={isPending || isSubmitting} className="w-full">
        Create account
      </Button>
    </form>
  );
}
