// Test-only Stripe double. Every suite injects it as the `StripeClient` that
// domain services accept, so no test mocks the `stripe` module and no test
// reaches the network. The SDK is imported for its webhook signing and
// signature-verification helpers alone; no client is constructed here and
// `@/lib/stripe` is imported type-only so no secret key is ever read.

import Stripe from 'stripe';

import type { StripeClient } from '@/lib/stripe';

/**
 * The signing secret tests sign webhook payloads with. `tests/support/test-env.ts`
 * is the first Vitest setup file, so it has already filled `STRIPE_WEBHOOK_SECRET`
 * when this module loads, and it leaves a value the environment exports alone.
 * Deriving the constant from the configured value keeps a payload signed here
 * verifiable inside a service that reads `env.STRIPE_WEBHOOK_SECRET`; the
 * fallback is the placeholder `test-env.ts` assigns.
 */
export const TEST_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? 'whsec_placeholder';

/** Signs a webhook payload the way Stripe does, with the SDK's own test-header helper. */
export function signStripeWebhookPayload(
  payload: string,
  secret: string = TEST_WEBHOOK_SECRET,
): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret });
}

/**
 * One attempted call to the double. `operation` is the SDK's dotted path
 * (`paymentIntents.create`, `transfers.createReversal`, ...). `args` holds the
 * positional arguments without the trailing request-options object, whose
 * idempotency key is recorded on its own field.
 */
export interface FakeStripeCall {
  operation: string;
  args: unknown[];
  idempotencyKey?: string;
  replayed?: boolean;
  result?: unknown;
  error?: { type: string; code?: string; message: string };
}

/** What a {@link FakeStripeError} can be constructed with. */
export interface FakeStripeErrorOptions {
  type?: string;
  code?: string;
  statusCode?: number;
}

/**
 * The Stripe-shaped failure a failed operation throws. It carries the fields a
 * caller inspects (`type`, `code`, and the SDK's `raw` body) without depending
 * on the SDK's internal error constructors. Messages name identifiers, codes
 * and amounts only — never a card-shaped value, token or payment payload.
 */
export class FakeStripeError extends Error {
  /** The Stripe error type, e.g. `api_error` or `invalid_request_error`. */
  readonly type: string;
  /** The Stripe error code when one applies, e.g. `insufficient_funds`. */
  readonly code?: string;
  /** The HTTP status Stripe would answer with. */
  readonly statusCode: number;
  /** The error body in the shape the SDK exposes as `raw`. */
  readonly raw: { message: string; type: string; code?: string };

  constructor(message: string, options: FakeStripeErrorOptions = {}) {
    super(message);
    this.name = 'FakeStripeError';
    this.type = options.type ?? 'api_error';
    this.code = options.code;
    this.statusCode = options.statusCode ?? (this.type === 'invalid_request_error' ? 400 : 500);
    this.raw = { message, type: this.type, code: this.code };
  }
}

/**
 * The parts of a Charge that carry the display-only card summary. Brand and
 * last four are the only card-derived values this double ever holds (R9).
 */
export interface FakeCharge {
  id: string;
  object: 'charge';
  payment_method_details: {
    type: 'card';
    card: { brand: string | null; last4: string | null };
  };
}

/** The parts of a PaymentMethod that carry the display-only card summary. */
export interface FakePaymentMethod {
  id: string;
  object: 'payment_method';
  type: 'card';
  card: { brand: string | null; last4: string | null };
}

/**
 * A stored PaymentIntent holding the fields this application reads. It omits
 * the rest of the SDK's object shape on purpose: the application never sets
 * `payment_method_types`, so that field is absent here too.
 */
export interface FakePaymentIntent {
  id: string;
  object: 'payment_intent';
  amount: number;
  currency: string;
  status: Stripe.PaymentIntent.Status;
  client_secret: string;
  metadata: Record<string, string>;
  /**
   * Present only when the create request set it: Stripe enables automatic
   * payment methods only when asked, so an intent created without the flag
   * must not read as enabled here.
   */
  automatic_payment_methods?: { enabled: boolean };
  amount_received?: number;
  /** Expanded latest charge, set once display-only card data has been patched on. */
  latest_charge?: FakeCharge | null;
  /** The same charge in list shape, for a reader that uses `charges.data[0]`. */
  charges?: { object: 'list'; data: FakeCharge[] };
  /** The attached card, for a reader that reads the summary off the payment method. */
  payment_method?: FakePaymentMethod | null;
  /** Display-only card summary patched by a test for the success-page path. */
  paymentBrand?: string | null;
  paymentLast4?: string | null;
}

/** Fields a test may set on a stored PaymentIntent through the patch test control. */
export interface FakePaymentIntentPatch {
  status?: Stripe.PaymentIntent.Status;
  amount_received?: number;
  paymentBrand?: string | null;
  paymentLast4?: string | null;
  latest_charge?: FakeCharge | string | null;
  charges?: { object: 'list'; data: FakeCharge[] };
  payment_method?: FakePaymentMethod | string | null;
  metadata?: Record<string, string>;
}

/** A stored connected account holding the capability flags this application reads. */
export interface FakeAccount {
  id: string;
  object: 'account';
  type: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
}

/** Capability flags a test may flip on a stored connected account. */
export interface FakeAccountPatch {
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  details_submitted?: boolean;
}

interface FakeRefund {
  id: string;
  object: 'refund';
  amount: number;
  payment_intent: string | null;
  currency: string;
  status: 'succeeded';
}

interface FakeTransfer {
  id: string;
  object: 'transfer';
  amount: number;
  currency: string;
  destination: string;
  transfer_group: string | null;
}

interface FakeTransferReversal {
  id: string;
  object: 'transfer_reversal';
  amount: number;
  transfer: string;
}

interface FakeAccountLink {
  object: 'account_link';
  url: string;
  expires_at: number;
}

/**
 * Keys only the SDK's `RequestOptions` carries, which no params object of the
 * operations below does. The SDK's overloaded shapes — `(params, options)` and
 * `(options)` — are told apart by them.
 */
const REQUEST_OPTION_KEYS: readonly string[] = [
  'apiKey',
  'apiVersion',
  'authenticator',
  'headers',
  'host',
  'idempotencyKey',
  'maxNetworkRetries',
  'port',
  'protocol',
  'stripeAccount',
  'timeout',
];

/** True when the value is a request-options object rather than a params object. */
function isRequestOptions(value: unknown): value is Stripe.RequestOptions {
  if (value === null || typeof value !== 'object') return false;
  return Object.keys(value).some((key) => REQUEST_OPTION_KEYS.includes(key));
}

/**
 * True when a value is a charge object the double stored. A patch may name
 * `latest_charge` with a bare charge id string, which names no stored charge,
 * so only an object carrying Stripe's own `object: 'charge'` type and an id is
 * one that can be indexed and looked up by id later.
 */
function isChargeObject(value: unknown): value is FakeCharge {
  if (value === null || typeof value !== 'object') return false;
  const candidate = value as { object?: unknown; id?: unknown };
  return candidate.object === 'charge' && typeof candidate.id === 'string';
}

/**
 * Metadata as Stripe returns it: values are strings, and a `null` a request
 * sends to unset a key leaves the key out.
 */
function normaliseMetadata(metadata: Stripe.MetadataParam | undefined): Record<string, string> {
  const normalised: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata ?? {})) {
    if (value !== null) normalised[key] = String(value);
  }
  return normalised;
}

/**
 * Serialises a call's arguments with object keys in sorted order, so two calls
 * sending the same parameters compare equal however their keys were ordered.
 * The idempotency cache compares a repeated key's parameters against this.
 */
function canonicalise(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalise(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => Number(left > right) - Number(left < right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalise(item)}`).join(',')}}`;
}

/** A cached idempotent response: the parameters it was produced from and the result. */
interface CachedIdempotentResult {
  params: string;
  result: unknown;
}

/** The error summary a {@link FakeStripeCall} carries for a failed call. */
function describeError(error: unknown): { type: string; code?: string; message: string } {
  if (error instanceof FakeStripeError) {
    return { type: error.type, code: error.code, message: error.message };
  }
  if (error instanceof Error) return { type: error.name, message: error.message };
  return { type: 'unknown_error', message: 'Unknown failure' };
}

/** Turns whatever a test armed a failure with into the error the call throws. */
function toFakeStripeError(
  operation: string,
  error?: string | Error | FakeStripeError,
): FakeStripeError {
  if (error instanceof FakeStripeError) return error;
  if (error instanceof Error) return new FakeStripeError(error.message, { type: 'api_error' });
  if (typeof error === 'string') return new FakeStripeError(error, { type: 'api_error' });
  // The default message names the operation only, so a failure never echoes a
  // payment payload, a session token or a card-shaped value.
  return new FakeStripeError(`Stripe operation ${operation} failed`, { type: 'api_error' });
}

/**
 * The fake objects carry the fields the application reads and leave out the
 * rest of the SDK's object shape, so they are cast to the SDK type at this
 * boundary alone and tests receive SDK-typed values without casting anything.
 */
function asStripeObject<T>(value: object): T {
  return value as unknown as T;
}

/**
 * A hand-written double for the Stripe method groups this application calls.
 * It records every attempted call, replays the first result for a repeated
 * idempotency key without allocating a second object, refuses a repeated key
 * whose parameters differ as Stripe does, and can be told to fail a named
 * operation once or until its failures are cleared.
 *
 * `implements StripeClient` is the compile-time guard: if the port gains a
 * member this double lacks, `tsc` fails here rather than in a test.
 */
export class FakeStripeClient implements StripeClient {
  /** Every attempted call in order, replays and failures included. */
  readonly calls: FakeStripeCall[] = [];

  /** The signing secret this double was configured with. */
  readonly webhookSecret: string;

  readonly paymentIntents: StripeClient['paymentIntents'] = {
    create: (params: Stripe.PaymentIntentCreateParams, options?: Stripe.RequestOptions) =>
      this.createPaymentIntent(params, options),
    retrieve: (
      id: string,
      paramsOrOptions?: Stripe.PaymentIntentRetrieveParams | Stripe.RequestOptions,
      options?: Stripe.RequestOptions,
    ) => this.retrievePaymentIntent(id, paramsOrOptions, options),
    cancel: (
      id: string,
      paramsOrOptions?: Stripe.PaymentIntentCancelParams | Stripe.RequestOptions,
      options?: Stripe.RequestOptions,
    ) => this.cancelPaymentIntent(id, paramsOrOptions, options),
  };

  readonly refunds: StripeClient['refunds'] = {
    create: (paramsOrOptions?: Stripe.RefundCreateParams | Stripe.RequestOptions, options?: Stripe.RequestOptions) =>
      this.createRefund(paramsOrOptions, options),
  };

  readonly transfers: StripeClient['transfers'] = {
    create: (params: Stripe.TransferCreateParams, options?: Stripe.RequestOptions) =>
      this.createTransfer(params, options),
    createReversal: (
      id: string,
      paramsOrOptions?: Stripe.TransferCreateReversalParams | Stripe.RequestOptions,
      options?: Stripe.RequestOptions,
    ) => this.createTransferReversal(id, paramsOrOptions, options),
  };

  readonly accounts: StripeClient['accounts'] = {
    create: (paramsOrOptions?: Stripe.AccountCreateParams | Stripe.RequestOptions, options?: Stripe.RequestOptions) =>
      this.createAccount(paramsOrOptions, options),
    retrieve: (
      idOrParamsOrOptions?: string | Stripe.AccountRetrieveParams | Stripe.RequestOptions,
      paramsOrOptions?: Stripe.AccountRetrieveParams | Stripe.RequestOptions,
      options?: Stripe.RequestOptions,
    ) => this.retrieveAccount(idOrParamsOrOptions, paramsOrOptions, options),
  };

  readonly accountLinks: StripeClient['accountLinks'] = {
    create: (params: Stripe.AccountLinkCreateParams, options?: Stripe.RequestOptions) =>
      this.createAccountLink(params, options),
  };

  readonly webhooks: StripeClient['webhooks'] = {
    constructEvent: (
      payload: string | Buffer,
      header: string | Buffer | Array<string>,
      secret: string,
      tolerance?: number,
      cryptoProvider?: Stripe.CryptoProvider,
      receivedAt?: number,
    ) => this.verifyWebhookSignature(payload, header, secret, tolerance, cryptoProvider, receivedAt),
  };

  /** Armed single-shot failures, one queue per operation. */
  private readonly nextFailures = new Map<string, FakeStripeError[]>();
  /** Armed persistent failures, one per operation. */
  private readonly persistentFailures = new Map<string, FakeStripeError>();
  /** Results of successful calls, keyed by operation and idempotency key. */
  private readonly idempotencyCache = new Map<string, CachedIdempotentResult>();
  /** Id counters, one per object prefix, so ids restart at 1 on `reset`. */
  private readonly counters = new Map<string, number>();
  private readonly intents = new Map<string, FakePaymentIntent>();
  /** Which stored intent owns each charge object, so a charge id resolves to its payment. */
  private readonly chargesById = new Map<string, FakePaymentIntent>();
  private readonly accountsById = new Map<string, FakeAccount>();
  private readonly transfersById = new Map<string, FakeTransfer>();

  /**
   * @param webhookSecret the signing secret this double is configured with; the
   * default is {@link TEST_WEBHOOK_SECRET}, the configured `STRIPE_WEBHOOK_SECRET`
   * with the test placeholder as its fallback. Verification itself always uses
   * the secret the caller passes, exactly as the SDK does.
   */
  constructor(webhookSecret: string = TEST_WEBHOOK_SECRET) {
    this.webhookSecret = webhookSecret;
  }

  // ---------------------------------------------------------------------------
  // Inspection and control
  // ---------------------------------------------------------------------------

  /** The results of every non-replayed successful call to `operation`, in call order. */
  results<T = unknown>(operation: string): T[] {
    return this.find(operation)
      .filter((call) => call.replayed !== true && call.error === undefined)
      .map((call) => call.result as T);
  }

  /** Every record for `operation`, replays and failures included. */
  find(operation: string): FakeStripeCall[] {
    return this.calls.filter((call) => call.operation === operation);
  }

  /** The same records as {@link find}, under the name some tests read better. */
  callsOf(operation: string): FakeStripeCall[] {
    return this.find(operation);
  }

  /** The most recent record for `operation`, whatever its outcome. */
  last(operation: string): FakeStripeCall | undefined {
    const records = this.find(operation);
    return records[records.length - 1];
  }

  /** The distinct operations attempted, in the order they were first called. */
  operations(): string[] {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const call of this.calls) {
      if (!seen.has(call.operation)) {
        seen.add(call.operation);
        names.push(call.operation);
      }
    }
    return names;
  }

  /** The stored PaymentIntents, in creation order. */
  createdIntents(): FakePaymentIntent[] {
    return [...this.intents.values()];
  }

  /** Empties the attempt log, leaving stored objects, armed failures and the idempotency cache. */
  clearCalls(): void {
    this.calls.length = 0;
  }

  /** Arms a single failure for the next call to `operation`. */
  failNext(operation: string, error?: string | Error | FakeStripeError): void {
    const queued = this.nextFailures.get(operation) ?? [];
    queued.push(toFakeStripeError(operation, error));
    this.nextFailures.set(operation, queued);
  }

  /** Makes every call to `operation` fail until {@link clearFailures}. */
  failOperation(operation: string, error?: string | Error | FakeStripeError): void {
    this.persistentFailures.set(operation, toFakeStripeError(operation, error));
  }

  /** Removes every armed failure, single-shot and persistent. */
  clearFailures(): void {
    this.nextFailures.clear();
    this.persistentFailures.clear();
  }

  /** Clears the log, armed failures, idempotency cache, stored objects and id counters. */
  reset(): void {
    this.clearCalls();
    this.clearFailures();
    this.idempotencyCache.clear();
    this.counters.clear();
    this.intents.clear();
    this.chargesById.clear();
    this.accountsById.clear();
    this.transfersById.clear();
  }

  // ---------------------------------------------------------------------------
  // Test controls: state tests reach, not Stripe API surface
  // ---------------------------------------------------------------------------

  /**
   * Sets fields on a stored PaymentIntent — `{ status: 'succeeded' }`, an
   * `amount_received`, or the display-only card summary the success-page
   * verification reads. A card summary given as `paymentBrand`/`paymentLast4`
   * is also exposed through `latest_charge`, `charges.data[0]` and
   * `payment_method`, so a service reading any of the SDK's shapes sees the
   * same values; a shape the patch sets itself is left alone.
   */
  patchPaymentIntent(id: string, patch: FakePaymentIntentPatch): FakePaymentIntent {
    const intent = this.requireIntent(id);
    Object.assign(intent, patch);
    const cardPatched = patch.paymentBrand !== undefined || patch.paymentLast4 !== undefined;
    if (cardPatched) {
      const card = { brand: intent.paymentBrand ?? null, last4: intent.paymentLast4 ?? null };
      if (patch.latest_charge === undefined && patch.charges === undefined) {
        const charge: FakeCharge = {
          id: this.nextId('ch'),
          object: 'charge',
          payment_method_details: { type: 'card', card },
        };
        intent.latest_charge = charge;
        intent.charges = { object: 'list', data: [charge] };
      }
      if (patch.payment_method === undefined) {
        intent.payment_method = {
          id: this.nextId('pm'),
          object: 'payment_method',
          type: 'card',
          card,
        };
      }
    }
    this.indexIntentCharges(intent);
    return intent;
  }

  /**
   * Records the intent that owns every charge object it now carries, whether
   * the double created the charge or the patch supplied it, so a later request
   * naming a charge id resolves to the payment it was taken for.
   */
  private indexIntentCharges(intent: FakePaymentIntent): void {
    const charges: unknown[] = [intent.latest_charge, ...(intent.charges?.data ?? [])];
    for (const charge of charges) {
      if (isChargeObject(charge)) this.chargesById.set(charge.id, intent);
    }
  }

  /** Flips the capability flags on a stored connected account before a capability sync. */
  patchAccount(id: string, patch: FakeAccountPatch): FakeAccount {
    return Object.assign(this.requireAccount(id), patch);
  }

  // ---------------------------------------------------------------------------
  // Recording, idempotency and failure injection
  // ---------------------------------------------------------------------------

  /**
   * Records one attempted call, honours its idempotency key, and throws any
   * failure armed for the operation. The record is appended in every outcome,
   * so `calls` is the complete attempt log. A repeated key replays the first
   * result only when it carries the same parameters, because Stripe answers a
   * key reused for a different request with an `idempotency_error`. Only a
   * successful first attempt populates the cache, so a retry after a failure
   * can succeed.
   */
  private async invoke<T>(
    operation: string,
    args: unknown[],
    options: Stripe.RequestOptions | undefined,
    perform: () => T,
  ): Promise<T> {
    const idempotencyKey = options?.idempotencyKey;

    const failure = this.takeFailure(operation);
    if (failure !== undefined) this.abortWithFailure(operation, args, failure, idempotencyKey);

    const params = canonicalise(args);
    if (idempotencyKey !== undefined) {
      const cacheKey = `${operation}\u0000${idempotencyKey}`;
      const cached = this.idempotencyCache.get(cacheKey);
      if (cached !== undefined) {
        if (cached.params !== params) {
          const error = new FakeStripeError(
            `Keys for idempotent requests can only be used with the same parameters they were first used with. Try using a key other than '${idempotencyKey}' if you meant to execute a different request.`,
            { type: 'idempotency_error', statusCode: 400 },
          );
          // The cached entry is left in place: Stripe keeps the first request's
          // result for that key and only refuses this differing call.
          this.calls.push({ operation, args, idempotencyKey, error: describeError(error) });
          throw error;
        }
        this.calls.push({ operation, args, idempotencyKey, replayed: true, result: cached.result });
        return cached.result as T;
      }
    }

    try {
      const result = perform();
      if (idempotencyKey !== undefined) {
        this.idempotencyCache.set(`${operation}\u0000${idempotencyKey}`, { params, result });
      }
      this.calls.push({ operation, args, idempotencyKey, result });
      return result;
    } catch (error) {
      this.calls.push({ operation, args, idempotencyKey, error: describeError(error) });
      throw error;
    }
  }

  /**
   * Records an attempted call that an armed failure aborted, then throws that
   * failure. The record is appended before the throw, so the attempt log is
   * complete either way.
   */
  private abortWithFailure(
    operation: string,
    args: unknown[],
    failure: FakeStripeError,
    idempotencyKey?: string,
  ): never {
    this.calls.push(
      idempotencyKey === undefined
        ? { operation, args, error: describeError(failure) }
        : { operation, args, idempotencyKey, error: describeError(failure) },
    );
    throw failure;
  }

  /** Consumes a single-shot failure for the operation, then falls through to a persistent one. */
  private takeFailure(operation: string): FakeStripeError | undefined {
    const queued = this.nextFailures.get(operation);
    if (queued !== undefined && queued.length > 0) {
      const failure = queued.shift();
      if (queued.length === 0) this.nextFailures.delete(operation);
      if (failure !== undefined) return failure;
    }
    return this.persistentFailures.get(operation);
  }

  /** Allocates the next deterministic id for an object prefix. */
  private nextId(prefix: string): string {
    const next = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, next);
    return `${prefix}_${next}`;
  }

  /** Reads a stored PaymentIntent or throws the SDK's resource-missing failure. */
  private requireIntent(id: string): FakePaymentIntent {
    const intent = this.intents.get(id);
    if (intent === undefined) {
      throw new FakeStripeError(`No such payment_intent: ${id}`, {
        type: 'invalid_request_error',
        code: 'resource_missing',
      });
    }
    return intent;
  }

  /**
   * Reads the stored PaymentIntent that owns a charge or throws the SDK's
   * resource-missing failure.
   */
  private requireChargeIntent(id: string): FakePaymentIntent {
    const intent = this.chargesById.get(id);
    if (intent === undefined) {
      throw new FakeStripeError(`No such charge: ${id}`, {
        type: 'invalid_request_error',
        code: 'resource_missing',
      });
    }
    return intent;
  }

  /** Reads a stored Transfer or throws the SDK's resource-missing failure. */
  private requireTransfer(id: string): FakeTransfer {
    const transfer = this.transfersById.get(id);
    if (transfer === undefined) {
      throw new FakeStripeError(`No such transfer: ${id}`, {
        type: 'invalid_request_error',
        code: 'resource_missing',
      });
    }
    return transfer;
  }

  /**
   * Reads a stored connected account or throws the SDK's resource-missing
   * failure. `resource` is the name Stripe uses for the reference in the
   * request: a transfer's account is reported as a `destination`.
   */
  private requireAccount(id: string, resource: 'account' | 'destination' = 'account'): FakeAccount {
    const account = this.accountsById.get(id);
    if (account === undefined) {
      throw new FakeStripeError(`No such ${resource}: ${id}`, {
        type: 'invalid_request_error',
        code: 'resource_missing',
      });
    }
    return account;
  }

  // ---------------------------------------------------------------------------
  // Stripe operations
  // ---------------------------------------------------------------------------

  private async createPaymentIntent(
    params: Stripe.PaymentIntentCreateParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.PaymentIntent>> {
    return this.invoke('paymentIntents.create', [params], options, () => {
      const id = this.nextId('pi');
      const intent: FakePaymentIntent = {
        id,
        object: 'payment_intent',
        amount: params.amount,
        currency: params.currency,
        status: 'requires_payment_method',
        client_secret: `${id}_secret`,
        metadata: normaliseMetadata(params.metadata),
      };
      // Stripe leaves the field off an intent whose create request omitted it,
      // so a checkout service that forgets to enable it stays visible to a test.
      if (params.automatic_payment_methods !== undefined) {
        intent.automatic_payment_methods = { enabled: params.automatic_payment_methods.enabled };
      }
      this.intents.set(id, intent);
      return asStripeObject<Stripe.Response<Stripe.PaymentIntent>>(intent);
    });
  }

  private async retrievePaymentIntent(
    id: string,
    paramsOrOptions?: Stripe.PaymentIntentRetrieveParams | Stripe.RequestOptions,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.PaymentIntent>> {
    const isOptions = isRequestOptions(paramsOrOptions);
    const requestOptions = options ?? (isOptions ? paramsOrOptions : undefined);
    const params = isOptions ? undefined : paramsOrOptions;
    return this.invoke(
      'paymentIntents.retrieve',
      params === undefined ? [id] : [id, params],
      requestOptions,
      () => asStripeObject<Stripe.Response<Stripe.PaymentIntent>>(this.requireIntent(id)),
    );
  }

  private async cancelPaymentIntent(
    id: string,
    paramsOrOptions?: Stripe.PaymentIntentCancelParams | Stripe.RequestOptions,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.PaymentIntent>> {
    const isOptions = isRequestOptions(paramsOrOptions);
    const requestOptions = options ?? (isOptions ? paramsOrOptions : undefined);
    const params = isOptions ? undefined : paramsOrOptions;
    return this.invoke(
      'paymentIntents.cancel',
      params === undefined ? [id] : [id, params],
      requestOptions,
      () => {
        const intent = this.requireIntent(id);
        // Stripe refuses to cancel a payment that already succeeded.
        if (intent.status === 'succeeded') {
          throw new FakeStripeError(`payment_intent ${id} has status succeeded and cannot be canceled`, {
            type: 'invalid_request_error',
          });
        }
        intent.status = 'canceled';
        return asStripeObject<Stripe.Response<Stripe.PaymentIntent>>(intent);
      },
    );
  }

  private async createRefund(
    paramsOrOptions?: Stripe.RefundCreateParams | Stripe.RequestOptions,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.Refund>> {
    const isOptions = isRequestOptions(paramsOrOptions);
    const requestOptions = options ?? (isOptions ? paramsOrOptions : undefined);
    const params = isOptions ? undefined : paramsOrOptions;
    return this.invoke('refunds.create', params === undefined ? [] : [params], requestOptions, () => {
      const intentId = params?.payment_intent;
      const chargeId = params?.charge;
      let intent: FakePaymentIntent;
      if (intentId !== undefined) {
        // A named intent must exist, as Stripe answers resource_missing for an
        // unknown one; a charge named beside it must resolve to a stored charge.
        intent = this.requireIntent(intentId);
        if (chargeId !== undefined) this.requireChargeIntent(chargeId);
      } else if (chargeId !== undefined) {
        // A refund naming only a charge belongs to the payment it was taken for.
        intent = this.requireChargeIntent(chargeId);
      } else {
        // Stripe refunds against a payment reference, so a request naming
        // neither refuses rather than refunding an invented amount.
        throw new FakeStripeError(
          'One of the following params should be provided for this request: payment_intent or charge.',
          { type: 'invalid_request_error', code: 'parameter_missing' },
        );
      }
      const refund: FakeRefund = {
        id: this.nextId('re'),
        object: 'refund',
        // An amount omitted from the request refunds what the payment collected.
        amount: params?.amount ?? intent.amount,
        payment_intent: intent.id,
        currency: intent.currency,
        status: 'succeeded',
      };
      return asStripeObject<Stripe.Response<Stripe.Refund>>(refund);
    });
  }

  private async createTransfer(
    params: Stripe.TransferCreateParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.Transfer>> {
    return this.invoke('transfers.create', [params], options, () => {
      this.requireAccount(params.destination, 'destination');
      const transfer: FakeTransfer = {
        id: this.nextId('tr'),
        object: 'transfer',
        amount: params.amount ?? 0,
        currency: params.currency,
        destination: params.destination,
        transfer_group: params.transfer_group ?? null,
      };
      this.transfersById.set(transfer.id, transfer);
      return asStripeObject<Stripe.Response<Stripe.Transfer>>(transfer);
    });
  }

  private async createTransferReversal(
    id: string,
    paramsOrOptions?: Stripe.TransferCreateReversalParams | Stripe.RequestOptions,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.TransferReversal>> {
    const isOptions = isRequestOptions(paramsOrOptions);
    const requestOptions = options ?? (isOptions ? paramsOrOptions : undefined);
    const params = isOptions ? undefined : paramsOrOptions;
    return this.invoke(
      'transfers.createReversal',
      params === undefined ? [id] : [id, params],
      requestOptions,
      () => {
        const transfer = this.requireTransfer(id);
        const reversal: FakeTransferReversal = {
          id: this.nextId('trr'),
          object: 'transfer_reversal',
          // An amount omitted from the request reverses the whole transfer.
          amount: params?.amount ?? transfer.amount,
          transfer: id,
        };
        return asStripeObject<Stripe.Response<Stripe.TransferReversal>>(reversal);
      },
    );
  }

  private async createAccount(
    paramsOrOptions?: Stripe.AccountCreateParams | Stripe.RequestOptions,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.Account>> {
    const isOptions = isRequestOptions(paramsOrOptions);
    const requestOptions = options ?? (isOptions ? paramsOrOptions : undefined);
    const params = isOptions ? undefined : paramsOrOptions;
    return this.invoke('accounts.create', params === undefined ? [] : [params], requestOptions, () => {
      const account: FakeAccount = {
        id: this.nextId('acct'),
        object: 'account',
        // Stripe leaves the type to the caller and reports an account created
        // without one as standard, so the double must not invent Express.
        type: params?.type ?? 'standard',
        charges_enabled: false,
        payouts_enabled: false,
        details_submitted: false,
      };
      this.accountsById.set(account.id, account);
      return asStripeObject<Stripe.Response<Stripe.Account>>(account);
    });
  }

  private async retrieveAccount(
    idOrParamsOrOptions?: string | Stripe.AccountRetrieveParams | Stripe.RequestOptions,
    paramsOrOptions?: Stripe.AccountRetrieveParams | Stripe.RequestOptions,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.Account>> {
    const id = typeof idOrParamsOrOptions === 'string' ? idOrParamsOrOptions : undefined;
    const requestOptions =
      options ??
      (isRequestOptions(paramsOrOptions)
        ? paramsOrOptions
        : isRequestOptions(idOrParamsOrOptions)
          ? idOrParamsOrOptions
          : undefined);
    return this.invoke('accounts.retrieve', id === undefined ? [] : [id], requestOptions, () => {
      if (id === undefined) {
        // The SDK's id-less overload reads the platform's own account, which
        // this application never does, so this double stores no such object.
        throw new FakeStripeError('accounts.retrieve needs an account id', {
          type: 'invalid_request_error',
        });
      }
      const account = this.requireAccount(id);
      return asStripeObject<Stripe.Response<Stripe.Account>>(account);
    });
  }

  private async createAccountLink(
    params: Stripe.AccountLinkCreateParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Response<Stripe.AccountLink>> {
    return this.invoke('accountLinks.create', [params], options, () => {
      this.requireAccount(params.account);
      const link: FakeAccountLink = {
        object: 'account_link',
        url: `https://connect.stripe.test/onboarding/${params.account}`,
        // Stripe's account links expire five minutes after they are minted.
        expires_at: Math.floor(Date.now() / 1000) + 300,
      };
      return asStripeObject<Stripe.Response<Stripe.AccountLink>>(link);
    });
  }

  /**
   * Delegates to the SDK's real signature check, so a payload signed with the
   * same secret verifies and a tampered payload or a wrong secret throws: only
   * the transport is fake. The signing secret is left out of the recorded
   * arguments so a call log never carries a credential. A failure armed for
   * `webhooks.constructEvent` fires here as it does for every other operation;
   * the method stays synchronous because the SDK's `constructEvent` is.
   */
  private verifyWebhookSignature(
    payload: string | Buffer,
    header: string | Buffer | Array<string>,
    secret: string,
    tolerance?: number,
    cryptoProvider?: Stripe.CryptoProvider,
    receivedAt?: number,
  ): Stripe.Event {
    const args: unknown[] = [payload, header];
    const failure = this.takeFailure('webhooks.constructEvent');
    if (failure !== undefined) this.abortWithFailure('webhooks.constructEvent', args, failure);
    try {
      const event = Stripe.webhooks.constructEvent(
        payload,
        header,
        secret,
        tolerance,
        cryptoProvider,
        receivedAt,
      );
      this.calls.push({ operation: 'webhooks.constructEvent', args, result: event });
      return event;
    } catch (error) {
      this.calls.push({ operation: 'webhooks.constructEvent', args, error: describeError(error) });
      throw error;
    }
  }
}

