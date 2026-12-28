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
 * The Stripe operations this application performs, as an injectable port:
 * domain services accept a `StripeClient`, production passes the singleton
 * above, and tests pass a hand-written double with no module mocking and no
 * cast. Every member keeps the SDK's own resource type, so a call through the
 * port is still checked against the SDK's parameter, option and result types.
 */
export interface StripeClient {
  paymentIntents: Pick<Stripe.PaymentIntentsResource, 'create' | 'retrieve' | 'cancel'>;
  refunds: Pick<Stripe.RefundsResource, 'create'>;
  transfers: Pick<Stripe.TransfersResource, 'create' | 'createReversal'>;
  accounts: Pick<Stripe.AccountsResource, 'create' | 'retrieve'>;
  accountLinks: Pick<Stripe.AccountLinksResource, 'create'>;
  webhooks: Pick<Stripe.Webhooks, 'constructEvent'>;
}
