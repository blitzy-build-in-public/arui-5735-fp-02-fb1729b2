import { describe, expect, it } from 'vitest';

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
