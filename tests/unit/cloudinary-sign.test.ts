import { createHash } from 'node:crypto';

import { v2 as cloudinary } from 'cloudinary';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import {
  buildImageUrl,
  destroyShopImage,
  signImageUpload,
  type ImageSize,
} from '@/lib/cloudinary';
import { ALLOWED_IMAGE_FORMATS } from '@/lib/constants';
import { env } from '@/lib/env';
import { UploadValidationError } from '@/lib/errors';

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
  destroySpy = vi.spyOn(cloudinary.uploader, 'destroy');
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
  });

  it('hands back a fresh public id per call', () => {
    const first = signImageUpload('shop-1');
    const second = signImageUpload('shop-1');

    expect(first.publicId).not.toBe(second.publicId);
    expect(first.signature).not.toBe(second.signature);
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
    ['a traversal out of the folder', 'shop-1', 'shops/shop-1/../shop-2/asset'],
    ['a traversal inside the segment', 'shop-1', 'shops/shop-1/a..b'],
    ['an invalid shop id', 'bad/id', 'shops/bad/id/asset'],
    ['an empty public id', 'shop-1', ''],
  ])('refuses %s before any SDK call', async (_label, shopId, publicId) => {
    await expect(destroyShopImage(shopId, publicId)).rejects.toBeInstanceOf(UploadValidationError);
    await expect(destroyShopImage(shopId, publicId)).rejects.toThrow('Image does not belong to this shop');
    expect(destroySpy).not.toHaveBeenCalled();
  });

  it('refuses a public id that is not a string', async () => {
    await expect(destroyShopImage('shop-1', null as unknown as string)).rejects.toBeInstanceOf(
      UploadValidationError,
    );
    await expect(destroyShopImage('shop-1', 42 as unknown as string)).rejects.toBeInstanceOf(
      UploadValidationError,
    );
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
