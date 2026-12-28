// Server-only: never import from a 'use client' module. This is the only module
// that reads the Stripe secret key, and it never re-exports it.
import Stripe from 'stripe';
import { env } from '@/lib/env';

/**
 * The configured Stripe server client. Constructed with the secret key alone:
 * the SDK pins its own API version, and retry safety comes from the
 * idempotency keys the callers pass rather than from SDK-level retries.
 */
export const stripe: Stripe = new Stripe(env.STRIPE_SECRET_KEY);

/**
 * The Stripe SDK client type that domain services accept as an injected
 * parameter, so tests can pass a fake client cast to it without module mocking.
 */
export type StripeClient = Stripe;
