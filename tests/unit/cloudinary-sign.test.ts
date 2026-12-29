import { createHash } from 'node:crypto';

import { v2 as cloudinary } from 'cloudinary';
import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import {
  buildImageUrl,
  destroyShopImage,
  signImageUpload,
  type ImageSize,
} from '@/lib/cloudinary';
import {
  ALLOWED_IMAGE_FORMATS,
  CARRIERS,
  CART_COOKIE_NAME,
  MAX_PRODUCT_IMAGES,
  MAX_UPLOAD_BYTES,
  MIN_CART_QUANTITY,
  SEARCH_PAGE_SIZE,
  SHIPPING_SPEED_LABELS,
  SHIPPING_SPEED_OPTIONS,
  SHIPPING_SPEEDS,
  shippingSpeedRank,
  type CarrierValue,
  type ShippingSpeedValue,
} from '@/lib/constants';
import { env } from '@/lib/env';
import {
  AuthenticationError,
  DomainError,
  OwnershipError,
  PaymentError,
  StockConflictError,
  UploadValidationError,
  type DomainErrorCode,
} from '@/lib/errors';
import { stripe, type StripeClient } from '@/lib/stripe';


// A fixed instant so the timestamp, the public id prefix and the signature are
// all reproducible: 2026-01-15T12:34:56.789Z.
const FIXED_NOW = Date.UTC(2026, 0, 15, 12, 34, 56, 789);
const FIXED_TIMESTAMP = Math.floor(FIXED_NOW / 1000);
const EXPECTED_ALLOWED_FORMATS = ALLOWED_IMAGE_FORMATS.join(',');
const UUID_V4 = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

/**
 * Recomputes the Cloudinary signature independently of the SDK: keys sorted
 * lexicographically, joined as `key=value&…`, then SHA-1 of that string plus
 * the API secret. These four keys carry no `&` value, so the SDK's parameter
 * encoding is a no-op.
 */
function expectedSignature(params: Record<string, string | number>): string {
  const toSign = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return createHash('sha1').update(`${toSign}${env.CLOUDINARY_API_SECRET}`).digest('hex');
}

let destroySpy: MockInstance;

beforeEach(() => {
  // `uploader.destroy` is replaced before any test runs and the replacement
  // rejects by default, so no test in this suite can reach Cloudinary: a
  // regression that let a request through would fail on this stub instead of
  // deleting a real asset. Tests that exercise the destroy path replace the
  // stub's behaviour with `mockResolvedValue` / `mockRejectedValue`.
  destroySpy = vi
    .spyOn(cloudinary.uploader, 'destroy')
    .mockRejectedValue(new Error('cloudinary.uploader.destroy is stubbed in this suite'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('cloudinary SDK configuration', () => {
  it('configures the SDK from the validated environment with secure delivery', () => {
    const config = cloudinary.config();

    expect(config.cloud_name).toBe(env.CLOUDINARY_CLOUD_NAME);
    expect(config.api_key).toBe(env.CLOUDINARY_API_KEY);
    expect(config.secure).toBe(true);
  });
});

describe('signImageUpload', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
  });

  it('mints a handshake for the shop folder with the allowlisted fields only', () => {
    const result = signImageUpload('shop-1');

    expect(result.folder).toBe('shops/shop-1');
    expect(result.publicId).toMatch(new RegExp(`^${FIXED_NOW}-${UUID_V4}$`));
    expect(result.timestamp).toBe(FIXED_TIMESTAMP);
    expect(result.allowedFormats).toBe(EXPECTED_ALLOWED_FORMATS);
    expect(result.cloudName).toBe(env.CLOUDINARY_CLOUD_NAME);
    expect(result.apiKey).toBe(env.CLOUDINARY_API_KEY);
    // Exactly the seven fields the upload form posts and nothing else: an eighth
    // field is either a credential handed to the browser or a parameter the
    // caller could try to send unsigned.
    expect(Object.keys(result).sort()).toEqual([
      'allowedFormats',
      'apiKey',
      'cloudName',
      'folder',
      'publicId',
      'signature',
      'timestamp',
    ]);
  });

  it('chooses the public id server-side as one segment inside the shop folder', () => {
    const result = signImageUpload('shop-1');

    // Cloudinary stores an upload at `<folder>/<public_id>`, so the two signed
    // fields compose the asset id that `destroyShopImage` later requires to
    // start with `shops/shop-1/`. A separator or a dot segment in the id would
    // place the asset, or the deletion, in another tenant's folder.
    expect(result.publicId).not.toContain('/');
    expect(result.publicId).not.toContain('..');
    expect(`${result.folder}/${result.publicId}`).toMatch(
      new RegExp(`^shops/shop-1/${FIXED_NOW}-${UUID_V4}$`),
    );
  });

  it('signs exactly the four allowlisted fields, matching an independent SHA-1', () => {
    const result = signImageUpload('shop-1');

    const signed = {
      allowed_formats: EXPECTED_ALLOWED_FORMATS,
      folder: result.folder,
      public_id: result.publicId,
      timestamp: result.timestamp,
    };

    expect(result.signature).toBe(expectedSignature(signed));
    // The SDK's own helper over the same four fields agrees, so the value is
    // what Cloudinary will recompute when the browser posts the upload form.
    expect(result.signature).toBe(
      cloudinary.utils.api_sign_request(signed, env.CLOUDINARY_API_SECRET),
    );
  });

  it('cannot be extended with a client-supplied field riding the signature', () => {
    const result = signImageUpload('shop-1');

    const withExtraField = expectedSignature({
      allowed_formats: EXPECTED_ALLOWED_FORMATS,
      folder: result.folder,
      public_id: result.publicId,
      timestamp: result.timestamp,
      upload_preset: 'client-supplied',
    });

    expect(result.signature).not.toBe(withExtraField);

    // A caller-chosen public id is a different signed message, so the id the
    // server picked cannot be swapped for one the caller prefers.
    const forClientChosenPublicId = expectedSignature({
      allowed_formats: EXPECTED_ALLOWED_FORMATS,
      folder: result.folder,
      public_id: 'shops/shop-1/client-chosen',
      timestamp: result.timestamp,
    });

    expect(result.signature).not.toBe(forClientChosenPublicId);
  });

  it('never returns the API secret and returns a full-length hex signature', () => {
    const result = signImageUpload('shop-1');

    expect(JSON.stringify(result)).not.toContain(env.CLOUDINARY_API_SECRET);
    expect(Object.hasOwn(result, 'apiSecret')).toBe(false);
    expect(Object.hasOwn(result, 'secret')).toBe(false);
    // SHA-1 in lowercase hex: 40 characters, no whitespace.
    expect(result.signature).toMatch(/^[0-9a-f]{40}$/);
  });

  it('hands back a fresh public id per call for the same shop folder', () => {
    const first = signImageUpload('shop-1');
    const second = signImageUpload('shop-1');

    expect(first.publicId).not.toBe(second.publicId);
    expect(first.signature).not.toBe(second.signature);
    expect(first.folder).toBe('shops/shop-1');
    expect(second.folder).toBe('shops/shop-1');
    expect(first.allowedFormats).toBe(EXPECTED_ALLOWED_FORMATS);
    expect(second.allowedFormats).toBe(EXPECTED_ALLOWED_FORMATS);
  });

  it('stamps the current time rather than a cached value', () => {
    vi.useRealTimers();
    const before = Math.floor(Date.now() / 1000);
    const result = signImageUpload('shop-1');
    const after = Math.floor(Date.now() / 1000);

    expect(Number.isInteger(result.timestamp)).toBe(true);
    expect(result.timestamp).toBeGreaterThanOrEqual(before);
    expect(result.timestamp).toBeLessThanOrEqual(after);
  });

  it.each(['shop-1', 'Shop_09', 'A-z_0-9', 'a'.repeat(64)])(
    'accepts the generated-id shape %s',
    (shopId) => {
      expect(signImageUpload(shopId).folder).toBe(`shops/${shopId}`);
    },
  );

  it.each([
    ['an empty string', ''],
    ['a nested path', 'shop/other'],
    ['a traversal segment', '../shop'],
    ['a dot', 'shop.one'],
    ['whitespace', 'shop one'],
    ['a trailing newline', 'shop\n'],
    ['a colon', 'shop:one'],
    ['a non-ASCII character', 'café'],
    ['a 65-character id', 'a'.repeat(65)],
  ])('rejects %s as a shop id', (_label, shopId) => {
    expect(() => signImageUpload(shopId)).toThrow(UploadValidationError);
    expect(() => signImageUpload(shopId)).toThrow('Invalid shop for image upload');
  });

  it('raises the upload-validation code so callers can map it to a field error', () => {
    try {
      signImageUpload('shop/other');
      expect.unreachable('signImageUpload should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(UploadValidationError);
      expect((error as UploadValidationError).code).toBe('UPLOAD_VALIDATION_FAILED');
    }
  });
});

describe('destroyShopImage', () => {
  it('destroys an asset inside the shop folder with CDN invalidation', async () => {
    destroySpy.mockResolvedValue({ result: 'ok' });

    const result = await destroyShopImage('shop-1', 'shops/shop-1/1234-asset');

    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledWith('shops/shop-1/1234-asset', { invalidate: true });
    expect(result).toEqual({ result: 'ok' });
  });

  it.each([
    ['an ok response', { result: 'ok' }, 'ok'],
    ['a not-found response', { result: 'not found' }, 'not found'],
    ['a non-string result', { result: 42 }, 'unknown'],
    ['an empty object', {}, 'unknown'],
    ['a null response', null, 'unknown'],
    ['a string response', 'ok', 'unknown'],
  ])('normalizes %s to a string result', async (_label, response, expected) => {
    destroySpy.mockResolvedValue(response);

    await expect(destroyShopImage('shop-1', 'shops/shop-1/asset')).resolves.toEqual({
      result: expected,
    });
  });

  it.each([
    ['another shop folder', 'shop-1', 'shops/shop-2/asset'],
    ['a shop sharing the id prefix', 'shop-1', 'shops/shop-10/asset'],
    ['a public id equal to the folder prefix', 'shop-1', 'shops/shop-1/'],
    ['a public id shorter than the prefix', 'shop-1', 'shops/shop-1'],
    ['a public id outside every shop folder', 'shop-1', 'logo'],
    ['a traversal out of the folder', 'shop-1', 'shops/shop-1/../shop-2/asset'],
    ['a traversal inside the segment', 'shop-1', 'shops/shop-1/a..b'],
    ['a dot-prefixed segment', 'shop-1', 'shops/shop-1/..hidden'],
    ['an invalid shop id', 'bad/id', 'shops/bad/id/asset'],
    ['an empty public id', 'shop-1', ''],
  ])('refuses %s before any SDK call', async (_label, shopId, publicId) => {
    await expect(destroyShopImage(shopId, publicId)).rejects.toBeInstanceOf(UploadValidationError);
    await expect(destroyShopImage(shopId, publicId)).rejects.toMatchObject({
      code: 'UPLOAD_VALIDATION_FAILED',
    });
    await expect(destroyShopImage(shopId, publicId)).rejects.toThrow(
      'Image does not belong to this shop',
    );
    expect(destroySpy).not.toHaveBeenCalled();
  });

  it('refuses a public id that is not a string', async () => {
    await expect(destroyShopImage('shop-1', null as unknown as string)).rejects.toBeInstanceOf(
      UploadValidationError,
    );
    await expect(destroyShopImage('shop-1', 42 as unknown as string)).rejects.toMatchObject({
      code: 'UPLOAD_VALIDATION_FAILED',
    });
    expect(destroySpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a coded error', Object.assign(new Error('Invalid credentials'), { code: '401' })],
    ['an uncoded error', new Error('socket hang up')],
  ])('logs identifiers only and rethrows %s', async (_label, failure) => {
    destroySpy.mockRejectedValue(failure);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(destroyShopImage('shop-1', 'shops/shop-1/asset')).rejects.toBe(failure);

    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith('cloudinary destroy failed', {
      shopId: 'shop-1',
      publicId: 'shops/shop-1/asset',
      code: (failure as { code?: string }).code,
    });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(env.CLOUDINARY_API_SECRET);
  });
});

describe('buildImageUrl', () => {
  const base = `https://res.cloudinary.com/${env.CLOUDINARY_CLOUD_NAME}/image/upload`;

  it.each<[string, string, ImageSize, string]>([
    ['a width', 'products/mug', 400, `${base}/f_auto,q_auto,c_fill,w_400/products/mug`],
    ['an object width', 'products/mug', { width: 800 }, `${base}/f_auto,q_auto,c_fill,w_800/products/mug`],
    [
      'a width and height',
      'products/mug',
      { width: 800, height: 600 },
      `${base}/f_auto,q_auto,c_fill,w_800,h_600/products/mug`,
    ],
    ['a nested asset path', 'shops/shop-1/abc.webp', 1, `${base}/f_auto,q_auto,c_fill,w_1/shops/shop-1/abc.webp`],
  ])('builds a delivery URL from %s', (_label, publicId, size, expected) => {
    const url = buildImageUrl(publicId, size);

    expect(url).toBe(expected);
    // The URL is a public delivery path: no credential ever appears in it.
    expect(url).not.toContain(env.CLOUDINARY_API_KEY);
    expect(url).not.toContain(env.CLOUDINARY_API_SECRET);
  });

  it('is a pure function of its arguments', () => {
    const first = buildImageUrl('shops/shop-1/mug-1', { width: 400 });
    const second = buildImageUrl('shops/shop-1/mug-1', { width: 400 });

    expect(first).toBe(second);
    expect(first.endsWith('/shops/shop-1/mug-1')).toBe(true);
  });

  it.each([
    ['an empty id', ''],
    ['a leading slash', '/products/mug'],
    ['a traversal segment', 'products/../shops/other/asset'],
    ['whitespace', 'products/hand made'],
    ['a tab', 'products/hand\tmade'],
  ])('rejects a public id that is %s', (_label, publicId) => {
    expect(() => buildImageUrl(publicId, 400)).toThrow(UploadValidationError);
    expect(() => buildImageUrl(publicId, 400)).toThrow('Invalid image identifier');
  });

  it.each([
    ['null', null],
    ['a number', 42],
  ])('rejects a public id that is %s', (_label, publicId) => {
    expect(() => buildImageUrl(publicId as unknown as string, 400)).toThrow(UploadValidationError);
  });

  it.each<[string, unknown]>([
    ['zero', 0],
    ['a negative width', -1],
    ['a fractional width', 1.5],
    ['NaN', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
    ['a numeric string', '400'],
    ['null', null],
    ['undefined', undefined],
    ['an empty object', {}],
    ['a zero object width', { width: 0 }],
    ['a negative object width', { width: -10 }],
    ['a fractional object width', { width: 100.5 }],
    ['a zero object height', { width: 400, height: 0 }],
    ['a fractional object height', { width: 400, height: 2.5 }],
    ['a null object height', { width: 400, height: null }],
  ])('rejects a size that is %s', (_label, size) => {
    expect(() => buildImageUrl('products/mug', size as ImageSize)).toThrow(UploadValidationError);
    expect(() => buildImageUrl('products/mug', size as ImageSize)).toThrow('Invalid image size');
  });
});

// src/lib/errors.ts
/** The constructor shape every built-in subclass shares. */
type DomainErrorConstructor =
  | typeof StockConflictError
  | typeof OwnershipError
  | typeof PaymentError
  | typeof UploadValidationError
  | typeof AuthenticationError;

/** The built-in subclasses with their documented code and default user-facing message. */
const BUILT_IN_ERRORS: Array<[string, DomainErrorConstructor, DomainErrorCode, string]> = [
  [
    'StockConflictError',
    StockConflictError,
    'STOCK_CONFLICT',
    'The requested quantity is no longer available.',
  ],
  [
    'OwnershipError',
    OwnershipError,
    'OWNERSHIP_DENIED',
    'You do not have access to this resource.',
  ],
  [
    'PaymentError',
    PaymentError,
    'PAYMENT_FAILED',
    'The payment could not be completed. Please try again.',
  ],
  [
    'UploadValidationError',
    UploadValidationError,
    'UPLOAD_VALIDATION_FAILED',
    'This file is not accepted. Please upload a valid image.',
  ],
  ['AuthenticationError', AuthenticationError, 'AUTHENTICATION_REQUIRED', 'Sign in to continue.'],
];

describe('DomainError', () => {
  it('carries its code, its message and the name of the class that was built', () => {
    const error = new DomainError('CUSTOM_CODE', 'Something the user can act on.');

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe('DomainError');
    expect(error.code).toBe('CUSTOM_CODE');
    expect(error.message).toBe('Something the user can act on.');
  });

  it('serializes to the code and the message only', () => {
    const error = new DomainError('CUSTOM_CODE', 'Something the user can act on.');

    expect(error.toJSON()).toEqual({
      code: 'CUSTOM_CODE',
      message: 'Something the user can act on.',
    });
    expect(Object.keys(error.toJSON())).toEqual(['code', 'message']);
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'CUSTOM_CODE',
      message: 'Something the user can act on.',
    });
  });

  it('adds no cause property when none is supplied', () => {
    const error = new DomainError('CUSTOM_CODE', 'Something the user can act on.');

    expect(Object.hasOwn(error, 'cause')).toBe(false);
    expect('cause' in error).toBe(false);
  });

  it('keeps a cause off the enumerable surface so it never reaches a log line', () => {
    const cause = new Error('provider payload with raw failure detail');
    const error = new DomainError('CUSTOM_CODE', 'User-facing sentence.', { cause });

    expect(error.cause).toBe(cause);
    const descriptor = Object.getOwnPropertyDescriptor(error, 'cause');
    expect(descriptor?.value).toBe(cause);
    expect(descriptor?.enumerable).toBe(false);
    expect(Object.keys(error)).not.toContain('cause');
    expect(Object.keys({ ...error })).not.toContain('cause');
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'CUSTOM_CODE',
      message: 'User-facing sentence.',
    });
    expect(JSON.stringify(error)).not.toContain('raw failure detail');
  });

  it('names a caller-defined subclass after the class that was constructed', () => {
    class RefundError extends DomainError {
      constructor(message = 'The refund could not be completed.') {
        super('REFUND_FAILED', message);
      }
    }

    const error = new RefundError();

    expect(error).toBeInstanceOf(DomainError);
    expect(error).toBeInstanceOf(RefundError);
    expect(error.name).toBe('RefundError');
    expect(error.code).toBe('REFUND_FAILED');
    expect(error.message).toBe('The refund could not be completed.');
  });
});

describe('built-in domain errors', () => {
  it.each(BUILT_IN_ERRORS)(
    '%s is a DomainError carrying code %s and a user-facing default message',
    (name, ErrorClass, expectedCode, expectedMessage) => {
      const error = new ErrorClass();

      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(DomainError);
      expect(error).toBeInstanceOf(ErrorClass);
      expect(error.name).toBe(name);
      expect(error.code).toBe(expectedCode);
      expect(error.message).toBe(expectedMessage);
      expect(error.toJSON()).toEqual({ code: expectedCode, message: expectedMessage });
    },
  );

  it.each(BUILT_IN_ERRORS)(
    '%s keeps its code and class name when given a specific message',
    (name, ErrorClass, expectedCode) => {
      const error = new ErrorClass('Only 2 of this variant are left.');

      expect(error.name).toBe(name);
      expect(error.code).toBe(expectedCode);
      expect(error.message).toBe('Only 2 of this variant are left.');
    },
  );

  it('uses the documented codes, one per built-in subclass', () => {
    const documented: DomainErrorCode[] = [
      'STOCK_CONFLICT',
      'OWNERSHIP_DENIED',
      'PAYMENT_FAILED',
      'UPLOAD_VALIDATION_FAILED',
      'AUTHENTICATION_REQUIRED',
    ];
    const builtInCodes = BUILT_IN_ERRORS.map(([, ErrorClass]) => new ErrorClass().code);

    expect(builtInCodes).toHaveLength(documented.length);
    expect(new Set(builtInCodes)).toEqual(new Set(documented));
  });

  it('propagates a cause through a subclass without making it enumerable', () => {
    const cause = new Error('card_declined');
    const error = new PaymentError(undefined, { cause });

    expect(error.message).toBe('The payment could not be completed. Please try again.');
    expect(error.code).toBe('PAYMENT_FAILED');
    expect(error.cause).toBe(cause);
    expect(Object.hasOwn(error, 'cause')).toBe(true);
    expect(Object.keys(error)).not.toContain('cause');
    expect(JSON.stringify(error)).not.toContain('card_declined');
  });
});

// src/lib/constants.ts
describe('shipping speeds', () => {
  it('declares the three speeds in rank order', () => {
    expect(SHIPPING_SPEEDS).toEqual(['STANDARD', 'EXPRESS', 'PRIORITY']);
    const ranks: readonly ShippingSpeedValue[] = SHIPPING_SPEEDS;
    expect(ranks).toHaveLength(3);
  });

  it('ranks STANDARD before EXPRESS before PRIORITY', () => {
    expect(shippingSpeedRank('STANDARD')).toBe(0);
    expect(shippingSpeedRank('EXPRESS')).toBe(1);
    expect(shippingSpeedRank('PRIORITY')).toBe(2);
  });

  it('returns the array index of each speed, so faster speeds rank higher', () => {
    for (const [index, speed] of SHIPPING_SPEEDS.entries()) {
      expect(shippingSpeedRank(speed)).toBe(index);
    }
    expect(shippingSpeedRank('PRIORITY')).toBeGreaterThan(shippingSpeedRank('EXPRESS'));
    expect(shippingSpeedRank('EXPRESS')).toBeGreaterThan(shippingSpeedRank('STANDARD'));
  });

  it('labels every speed', () => {
    expect(SHIPPING_SPEED_LABELS).toEqual({
      STANDARD: 'Standard',
      EXPRESS: 'Express',
      PRIORITY: 'Priority',
    });
    for (const speed of SHIPPING_SPEEDS) {
      expect(SHIPPING_SPEED_LABELS[speed].length).toBeGreaterThan(0);
    }
  });

  it('builds the select options from the speeds in rank order', () => {
    expect(SHIPPING_SPEED_OPTIONS).toEqual([
      { value: 'STANDARD', label: 'Standard' },
      { value: 'EXPRESS', label: 'Express' },
      { value: 'PRIORITY', label: 'Priority' },
    ]);
    expect(SHIPPING_SPEED_OPTIONS.map((option) => option.value)).toEqual([...SHIPPING_SPEEDS]);
    expect(SHIPPING_SPEED_OPTIONS.map((option) => option.label)).toEqual(
      SHIPPING_SPEEDS.map((speed) => SHIPPING_SPEED_LABELS[speed]),
    );
  });
});

describe('catalogue and upload limits', () => {
  it('pages search results at 24 per page', () => {
    expect(SEARCH_PAGE_SIZE).toBe(24);
  });

  it('caps a product at 8 photos', () => {
    expect(MAX_PRODUCT_IMAGES).toBe(8);
  });

  it('caps one uploaded image at 8 MB in bytes', () => {
    expect(MAX_UPLOAD_BYTES).toBe(8 * 1024 * 1024);
    expect(MAX_UPLOAD_BYTES).toBe(8388608);
  });

  it('accepts the four raster image formats and nothing else', () => {
    expect(ALLOWED_IMAGE_FORMATS).toEqual(['jpg', 'jpeg', 'png', 'webp']);
    expect(new Set(ALLOWED_IMAGE_FORMATS).size).toBe(ALLOWED_IMAGE_FORMATS.length);
    for (const format of ALLOWED_IMAGE_FORMATS) {
      expect(format).toBe(format.toLowerCase());
    }
  });
});

describe('cart rules', () => {
  it('floors a cart line at one unit, leaving stock as the only cap', () => {
    expect(MIN_CART_QUANTITY).toBe(1);
  });

  it('names the guest-cart cookie once for every reader and writer', () => {
    expect(CART_COOKIE_NAME).toBe('hm_cart');
  });
});

describe('carriers', () => {
  it('lists the four carriers a seller may ship with', () => {
    expect(CARRIERS).toEqual(['USPS', 'UPS', 'FedEx', 'DHL']);
    expect(new Set(CARRIERS).size).toBe(CARRIERS.length);
    const carriers: readonly CarrierValue[] = CARRIERS;
    expect(carriers).toHaveLength(4);
  });
});

// src/lib/stripe.ts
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
