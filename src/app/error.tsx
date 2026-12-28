'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import type { ReactElement } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardBody } from '@/components/ui/card';

/**
 * Props an App Router error boundary receives: the error that was thrown, carrying the `digest`
 * Next.js assigns to correlate it with the server log, and `reset`, which re-renders the failed
 * segment in place.
 */
export type GlobalErrorProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

/**
 * Route error boundary for every segment rendered inside the root layout: the one place a user sees
 * an unexpected failure.
 *
 * The boundary renders the failure, never the failure's internals: the thrown error's message and
 * stack can carry a payment payload, a token, an identifier or an internal path, so neither reaches
 * the copy shown to the user and neither reaches the browser console. The digest Next.js assigns is
 * the only value logged, because the server log holding the detail is keyed by it. Nothing is
 * caught or swallowed here — the boundary reports the failure through the `Alert` primitive and
 * offers `reset()`; `Try again` is a native button, so it stays keyboard-operable with the shared
 * focus ring.
 */
export default function GlobalError({ error, reset }: GlobalErrorProps): ReactElement {
  const { digest } = error;

  useEffect(() => {
    // Digest only: a message or stack logged in the browser could expose a payment payload or a
    // credential to any script running on the page.
    console.error('Route error', { digest });
  }, [digest]);

  return (
    <main className="mx-auto flex min-h-full max-w-lg flex-col gap-4 px-4 py-16">
      <Card>
        <CardBody className="flex flex-col gap-4">
          <h1 className="text-2xl font-semibold text-text">Something went wrong</h1>
          {/* The `danger` tone already carries `role="alert"`, so the message is announced as soon
              as the boundary mounts. */}
          <Alert tone="danger" title="We couldn't finish that request">
            The error has been recorded, so you can try that request again or head back to the home
            page.
          </Alert>
          <p className="text-sm text-text-muted">
            If this keeps happening, come back in a few minutes.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {/* `reset()` is the recovery primitive the framework hands an error boundary: it
                re-renders the failed segment. A Server Component failure it replays from the RSC
                payload already delivered is not refetched, so `Back to home` is the way out of
                that case. */}
            <Button onClick={() => reset()}>Try again</Button>
            <Button variant="secondary" asChild>
              <Link href="/">Back to home</Link>
            </Button>
          </div>
        </CardBody>
      </Card>
    </main>
  );
}
