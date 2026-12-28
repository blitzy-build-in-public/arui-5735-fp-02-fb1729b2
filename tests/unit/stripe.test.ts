import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import { env } from '@/lib/env';
import { stripe, type StripeClient } from '@/lib/stripe';

/** The authenticator function the SDK stores on the client, which sets the Authorization header. */
type StripeAuthenticator = (request: { headers: Record<string, string> }) => Promise<void>;

/**
 * The subset of the SDK client's internal surface these tests read: the
 * configured API fields and the authenticator. Reading them lets the tests
 * prove how the client was configured without issuing a request.
 */
interface StripeInternals {
  _authenticator: StripeAuthenticator;
  getApiField(key: string): unknown;
}

/** Reads the SDK's internal surface from the configured client. */
function internalsOf(client: Stripe): StripeInternals {
  return client as unknown as StripeInternals;
}

describe('stripe client', () => {
  it('exposes a Stripe SDK client constructed at import with the SDK defaults', () => {
    expect(stripe).toBeInstanceOf(Stripe);
    expect(internalsOf(stripe).getApiField('host')).toBe('api.stripe.com');
    expect(internalsOf(stripe).getApiField('protocol')).toBe('https');
    // Constructed with the secret key alone, so the client pins the SDK's API version.
    expect(internalsOf(stripe).getApiField('version')).toBe(Stripe.API_VERSION);
  });

  it('authenticates with the secret key from the validated environment', async () => {
    const request = { headers: {} as Record<string, string> };

    await internalsOf(stripe)._authenticator(request);

    expect(request.headers.Authorization).toBe(`Bearer ${env.STRIPE_SECRET_KEY}`);
  });

  it('is a module singleton, so every caller shares one configured client', async () => {
    const again = await import('@/lib/stripe');

    expect(again.stripe).toBe(stripe);
  });

  it('exports the client type domain services accept as an injected parameter', () => {
    // Compile-time check: the exported singleton satisfies the injectable type.
    const client: StripeClient = stripe;

    expect(client).toBe(stripe);
  });
});
