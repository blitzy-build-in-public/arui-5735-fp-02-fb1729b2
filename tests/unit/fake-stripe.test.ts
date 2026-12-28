// Vitest's globals are enabled in `vitest.config.ts`, but tsconfig.json declares
// no `vitest/globals` types, so an unimported `describe` fails `tsc --noEmit`.
// The explicit import keeps the suite type-checked, as every suite here does.
import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import { env } from '@/lib/env';
import type { StripeClient } from '@/lib/stripe';

import {
  FakeStripeClient,
  FakeStripeError,
  TEST_WEBHOOK_SECRET,
  signStripeWebhookPayload,
  type FakeCharge,
  type FakePaymentIntentPatch,
} from '../support/fake-stripe';

const PAYMENT_INTENT_PARAMS: Stripe.PaymentIntentCreateParams = { amount: 2599, currency: 'usd' };
const CHECKOUT_IDEMPOTENCY_KEY = 'checkout_5f0e3a1c-0000-4000-8000-000000000001';
const REFUND_REFERENCE_REQUIRED =
  'One of the following params should be provided for this request: payment_intent or charge.';
const ONBOARDING_URLS = {
  refresh_url: 'http://localhost:3000/seller/onboarding?status=refresh',
  return_url: 'http://localhost:3000/seller/onboarding?status=return',
};
const WEBHOOK_PAYLOAD = JSON.stringify({
  id: 'evt_1',
  object: 'event',
  type: 'payment_intent.succeeded',
});
// Assembled at run time so no literal in the suite carries a signing-secret shape.
const DIFFERENT_SECRET = ['whsec', 'other'].join('_');

/**
 * Stripe enables automatic payment methods only when the create request asks,
 * so the stored intent must show the flag exactly when the request carried it.
 */
const automaticPaymentMethodsCases: Array<{
  label: string;
  params: Pick<Stripe.PaymentIntentCreateParams, 'automatic_payment_methods'>;
  expected: { enabled: boolean } | undefined;
}> = [
  {
    label: 'leaves automatic_payment_methods off an intent whose request omitted it',
    params: {},
    expected: undefined,
  },
  {
    label: 'records the automatic_payment_methods an intent was created with',
    params: { automatic_payment_methods: { enabled: true } },
    expected: { enabled: true },
  },
];

/** One request naming a resource the double has never stored, and the message Stripe answers with. */
interface MissingResourceCase {
  label: string;
  operation: string;
  call: (client: FakeStripeClient) => Promise<unknown>;
  message: string;
}

const missingResourceCases: MissingResourceCase[] = [
  {
    label: 'a refund naming an unknown payment intent',
    operation: 'refunds.create',
    call: (client) => client.refunds.create({ payment_intent: 'pi_missing' }),
    message: 'No such payment_intent: pi_missing',
  },
  {
    label: 'a refund naming an unknown charge',
    operation: 'refunds.create',
    call: (client) => client.refunds.create({ charge: 'ch_missing' }),
    message: 'No such charge: ch_missing',
  },
  {
    label: 'a transfer naming an unknown destination',
    operation: 'transfers.create',
    call: (client) =>
      client.transfers.create({ amount: 500, currency: 'usd', destination: 'acct_missing' }),
    message: 'No such destination: acct_missing',
  },
  {
    label: 'a reversal of an unknown transfer',
    operation: 'transfers.createReversal',
    call: (client) => client.transfers.createReversal('tr_missing'),
    message: 'No such transfer: tr_missing',
  },
  {
    label: 'an account link for an unknown account',
    operation: 'accountLinks.create',
    call: (client) =>
      client.accountLinks.create({
        account: 'acct_missing',
        type: 'account_onboarding',
        ...ONBOARDING_URLS,
      }),
    message: 'No such account: acct_missing',
  },
];

/**
 * A charge a test supplies itself rather than letting the double create one.
 * Its id is fixed so a case can name it in a refund request.
 */
const PATCHED_CHARGE: FakeCharge = {
  id: 'ch_patched',
  object: 'charge',
  payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242' } },
};

/**
 * Refund requests that name no payment reference at all. Stripe refuses both
 * with the same `parameter_missing` error rather than refunding an amount no
 * payment was ever named for.
 */
const refundWithoutReferenceCases: Array<{
  label: string;
  call: (client: FakeStripeClient) => Promise<unknown>;
}> = [
  {
    label: 'a refund request carrying no params at all',
    call: (client) => client.refunds.create(),
  },
  {
    label: 'a refund request that names only an amount',
    call: (client) => client.refunds.create({ amount: 1000 }),
  },
];

/**
 * Every way a stored intent comes to carry a charge: the one the double
 * creates from a patched card summary, one a patch supplies as `latest_charge`,
 * and one it supplies in `charges.data`. The double numbers ids from 1 on a
 * fresh client, so the charge it creates first is `ch_1`.
 */
const storedChargeCases: Array<{ label: string; patch: FakePaymentIntentPatch; chargeId: string }> = [
  {
    label: 'the charge the double created for a patched card summary',
    patch: { paymentBrand: 'visa', paymentLast4: '4242' },
    chargeId: 'ch_1',
  },
  {
    label: 'a charge the patch supplied as latest_charge',
    patch: { latest_charge: PATCHED_CHARGE },
    chargeId: PATCHED_CHARGE.id,
  },
  {
    label: 'a charge the patch supplied in charges.data',
    patch: { charges: { object: 'list', data: [PATCHED_CHARGE] } },
    chargeId: PATCHED_CHARGE.id,
  },
];

/** One signed webhook probe: what was signed, what is verified, and the event it should yield. */
interface WebhookCase {
  label: string;
  signed: string;
  verified: string;
  signWith: string;
  expectedEventId: string | undefined;
}

const webhookCases: WebhookCase[] = [
  {
    label: 'verifies a payload signed with the configured secret',
    signed: WEBHOOK_PAYLOAD,
    verified: WEBHOOK_PAYLOAD,
    signWith: TEST_WEBHOOK_SECRET,
    expectedEventId: 'evt_1',
  },
  {
    label: 'rejects a payload changed after it was signed',
    signed: WEBHOOK_PAYLOAD,
    verified: WEBHOOK_PAYLOAD.replace('payment_intent.succeeded', 'payment_intent.payment_failed'),
    signWith: TEST_WEBHOOK_SECRET,
    expectedEventId: undefined,
  },
  {
    label: 'rejects a signature made with a different secret',
    signed: WEBHOOK_PAYLOAD,
    verified: WEBHOOK_PAYLOAD,
    signWith: DIFFERENT_SECRET,
    expectedEventId: undefined,
  },
];

describe('FakeStripeClient payment intent creation', () => {
  it.each(automaticPaymentMethodsCases)('$label', async ({ params, expected }) => {
    const client = new FakeStripeClient();
    const requested = { ...PAYMENT_INTENT_PARAMS, ...params };

    const intent = await client.paymentIntents.create(requested);

    const stored = client.createdIntents()[0];
    expect('automatic_payment_methods' in intent).toBe(expected !== undefined);
    expect(stored?.automatic_payment_methods).toEqual(expected);
    expect(client.last('paymentIntents.create')?.args[0]).toEqual(requested);
  });
});

describe('FakeStripeClient idempotency', () => {
  it('replays the first result when a repeated key carries the same parameters', async () => {
    const client = new FakeStripeClient();

    const first = await client.paymentIntents.create(PAYMENT_INTENT_PARAMS, {
      idempotencyKey: CHECKOUT_IDEMPOTENCY_KEY,
    });
    // The same parameters written in another key order are the same request.
    const second = await client.paymentIntents.create(
      { currency: 'usd', amount: 2599 },
      { idempotencyKey: CHECKOUT_IDEMPOTENCY_KEY },
    );

    expect(second.id).toBe(first.id);
    expect(client.createdIntents()).toHaveLength(1);
    const calls = client.find('paymentIntents.create');
    expect(calls).toHaveLength(2);
    expect(calls[0]?.replayed).toBeUndefined();
    expect(calls[1]?.replayed).toBe(true);
  });

  it('refuses a repeated key sent with different parameters and keeps the first result cached', async () => {
    const client = new FakeStripeClient();
    const first = await client.paymentIntents.create(PAYMENT_INTENT_PARAMS, {
      idempotencyKey: CHECKOUT_IDEMPOTENCY_KEY,
    });

    const failure = await client.paymentIntents
      .create({ ...PAYMENT_INTENT_PARAMS, amount: 5100 }, { idempotencyKey: CHECKOUT_IDEMPOTENCY_KEY })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FakeStripeError);
    const error = failure as FakeStripeError;
    expect(error.type).toBe('idempotency_error');
    expect(error.code).toBeUndefined();
    expect(error.statusCode).toBe(400);
    expect(error.message).toContain(CHECKOUT_IDEMPOTENCY_KEY);
    const failed = client.last('paymentIntents.create');
    expect(failed?.error).toMatchObject({ type: 'idempotency_error', message: error.message });
    expect(failed?.result).toBeUndefined();
    expect(client.createdIntents()).toHaveLength(1);

    const replayed = await client.paymentIntents.create(PAYMENT_INTENT_PARAMS, {
      idempotencyKey: CHECKOUT_IDEMPOTENCY_KEY,
    });

    expect(replayed.id).toBe(first.id);
    expect(client.last('paymentIntents.create')?.replayed).toBe(true);
  });

  it('does not cache a failed first attempt, so the same key can succeed on a retry', async () => {
    const client = new FakeStripeClient();
    client.failNext('paymentIntents.create', 'temporary_unavailability');

    await expect(
      client.paymentIntents.create(PAYMENT_INTENT_PARAMS, {
        idempotencyKey: CHECKOUT_IDEMPOTENCY_KEY,
      }),
    ).rejects.toThrow('temporary_unavailability');

    const retried = await client.paymentIntents.create(PAYMENT_INTENT_PARAMS, {
      idempotencyKey: CHECKOUT_IDEMPOTENCY_KEY,
    });

    expect(retried.id).toBe('pi_1');
    expect(client.createdIntents()).toHaveLength(1);
    const calls = client.find('paymentIntents.create');
    expect(calls.map((call) => call.error !== undefined)).toEqual([true, false]);
    expect(calls[1]?.replayed).toBeUndefined();
  });
});

describe('FakeStripeClient accounts.create', () => {
  it.each<[string, Stripe.AccountCreateParams, string]>([
    ['reports an account created without a type as standard', {}, 'standard'],
    ['reports an account created as Express as express', { type: 'express' }, 'express'],
  ])('%s', async (_label, params, expectedType) => {
    const client = new FakeStripeClient();

    const account = await client.accounts.create(params);

    expect(account.type).toBe(expectedType);
    expect(client.last('accounts.create')?.args[0]).toEqual(params);
  });
});

describe('FakeStripeClient missing resources', () => {
  it.each(missingResourceCases)(
    'rejects $label with resource_missing and records the attempt',
    async ({ operation, call, message }) => {
      const client = new FakeStripeClient();

      const failure = await call(client).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(FakeStripeError);
      expect(failure).toMatchObject({
        type: 'invalid_request_error',
        code: 'resource_missing',
        message,
      });
      expect(client.last(operation)?.error).toEqual({
        type: 'invalid_request_error',
        code: 'resource_missing',
        message,
      });
      expect(client.results(operation)).toHaveLength(0);
    },
  );

  it('succeeds against identifiers the double stored', async () => {
    const client = new FakeStripeClient();
    const account = await client.accounts.create({ type: 'express' });
    const intent = await client.paymentIntents.create(PAYMENT_INTENT_PARAMS);

    const partialRefund = await client.refunds.create({ payment_intent: intent.id, amount: 1000 });
    const fullRefund = await client.refunds.create({ payment_intent: intent.id });
    const transfer = await client.transfers.create({
      amount: 2000,
      currency: 'usd',
      destination: account.id,
    });
    const reversal = await client.transfers.createReversal(transfer.id);
    const link = await client.accountLinks.create({
      account: account.id,
      type: 'account_onboarding',
      ...ONBOARDING_URLS,
    });

    expect(partialRefund.amount).toBe(1000);
    expect(fullRefund.amount).toBe(PAYMENT_INTENT_PARAMS.amount);
    expect(reversal.amount).toBe(2000);
    expect(link.url).toContain(account.id);
  });
});

describe('FakeStripeClient refunds.create', () => {
  it.each(refundWithoutReferenceCases)(
    'rejects $label with parameter_missing and records the attempt',
    async ({ call }) => {
      const client = new FakeStripeClient();

      const failure = await call(client).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(FakeStripeError);
      expect(failure).toMatchObject({
        type: 'invalid_request_error',
        code: 'parameter_missing',
        message: REFUND_REFERENCE_REQUIRED,
      });
      expect(client.last('refunds.create')?.error).toEqual({
        type: 'invalid_request_error',
        code: 'parameter_missing',
        message: REFUND_REFERENCE_REQUIRED,
      });
      expect(client.results('refunds.create')).toHaveLength(0);
    },
  );

  it.each(storedChargeCases)(
    'refunds $label through the payment it was taken for',
    async ({ patch, chargeId }) => {
      const client = new FakeStripeClient();
      const intent = await client.paymentIntents.create(PAYMENT_INTENT_PARAMS);
      client.patchPaymentIntent(intent.id, patch);

      const refund = await client.refunds.create({ charge: chargeId });

      expect(refund.amount).toBe(PAYMENT_INTENT_PARAMS.amount);
      expect(refund.currency).toBe(PAYMENT_INTENT_PARAMS.currency);
      expect(refund.payment_intent).toBe(intent.id);
    },
  );

  it('validates a charge named beside a stored payment intent', async () => {
    const client = new FakeStripeClient();
    const intent = await client.paymentIntents.create(PAYMENT_INTENT_PARAMS);

    const failure = await client.refunds
      .create({ payment_intent: intent.id, charge: 'ch_missing' })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FakeStripeError);
    expect(failure).toMatchObject({
      type: 'invalid_request_error',
      code: 'resource_missing',
      message: 'No such charge: ch_missing',
    });
    expect(client.results('refunds.create')).toHaveLength(0);
  });
});

describe('FakeStripeClient webhook verification', () => {
  it('fails the next verification when a single-shot failure is armed, then recovers', () => {
    const client = new FakeStripeClient();
    const header = signStripeWebhookPayload(WEBHOOK_PAYLOAD);
    client.failNext('webhooks.constructEvent');

    expect(() =>
      client.webhooks.constructEvent(WEBHOOK_PAYLOAD, header, TEST_WEBHOOK_SECRET),
    ).toThrow(FakeStripeError);

    const failed = client.last('webhooks.constructEvent');
    expect(failed?.error).toEqual({
      type: 'api_error',
      message: 'Stripe operation webhooks.constructEvent failed',
    });
    // The signing secret stays out of the call log.
    expect(failed?.args).toEqual([WEBHOOK_PAYLOAD, header]);

    const event = client.webhooks.constructEvent(WEBHOOK_PAYLOAD, header, TEST_WEBHOOK_SECRET);
    expect(event.id).toBe('evt_1');
    expect(client.results('webhooks.constructEvent')).toHaveLength(1);
  });

  it('keeps failing while a persistent failure is armed, until failures are cleared', () => {
    const client = new FakeStripeClient();
    const header = signStripeWebhookPayload(WEBHOOK_PAYLOAD);
    client.failOperation('webhooks.constructEvent', 'verification_unavailable');

    const verify = () => client.webhooks.constructEvent(WEBHOOK_PAYLOAD, header, TEST_WEBHOOK_SECRET);
    expect(verify).toThrow('verification_unavailable');
    expect(verify).toThrow('verification_unavailable');
    expect(client.find('webhooks.constructEvent')).toHaveLength(2);
    expect(client.results('webhooks.constructEvent')).toHaveLength(0);

    client.clearFailures();

    expect(verify().id).toBe('evt_1');
  });

  it.each(webhookCases)('$label', ({ signed, verified, signWith, expectedEventId }) => {
    const client = new FakeStripeClient();
    const header = signStripeWebhookPayload(signed, signWith);

    if (expectedEventId === undefined) {
      expect(() =>
        client.webhooks.constructEvent(verified, header, TEST_WEBHOOK_SECRET),
      ).toThrow();
      expect(client.last('webhooks.constructEvent')?.error).toBeDefined();
      return;
    }

    expect(client.webhooks.constructEvent(verified, header, TEST_WEBHOOK_SECRET).id).toBe(
      expectedEventId,
    );
  });

  it('signs with the webhook secret the application is configured with', () => {
    // test-env.ts guarantees the variable is set before any test module loads.
    expect(typeof process.env.STRIPE_WEBHOOK_SECRET).toBe('string');
    expect(TEST_WEBHOOK_SECRET).toBe(env.STRIPE_WEBHOOK_SECRET);
    expect(new FakeStripeClient().webhookSecret).toBe(env.STRIPE_WEBHOOK_SECRET);
  });
});

describe('FakeStripeClient contract', () => {
  it('is assignable to the StripeClient port domain services accept without a cast', () => {
    // Compile-time check: the double satisfies every member the port declares.
    const client: StripeClient = new FakeStripeClient();

    expect(client).toBeInstanceOf(FakeStripeClient);
  });
});
