// Integration suite for the platform commission module (src/server/pricing/settings.ts).
//
// The module owns the single `platform_fee_bps` PlatformSetting row, so these assertions run
// against PostgreSQL: the upsert that creates-or-updates the row, the explicit timestamp it
// records and the string column's round trip are database behaviours a mock cannot exhibit.
// This key is touched only by this suite; it is emptied before every test and once more on
// teardown so no suite running beside this one observes a rate left behind here.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import type { PlatformSetting } from '@prisma/client';

import {
  PLATFORM_FEE_KEY,
  getPlatformFeeBps,
  updatePlatformFeeBps,
} from '@/server/pricing/settings';

import { testDb } from '../support/db';
import { createPlatformSetting, createUser } from '../support/factories';

// The exact text a corrupt stored value is refused with: it names the key and the accepted
// shape and never the stored value, so asserting equality also proves the value is not echoed.
const UNREADABLE_MESSAGE = `Platform setting ${PLATFORM_FEE_KEY} is unreadable: its value must be an integer between 0 and 5000 inclusive`;

/** Empties the singleton commission row so every test starts from a known absent state. */
async function deleteFeeSetting(): Promise<void> {
  await testDb.platformSetting.deleteMany({ where: { key: PLATFORM_FEE_KEY } });
}

/** Reads the singleton row, failing with a clear message when the write did not land. */
async function readFeeSetting(): Promise<PlatformSetting> {
  const row = await testDb.platformSetting.findUnique({ where: { key: PLATFORM_FEE_KEY } });
  if (row === null) {
    throw new Error(`expected a ${PLATFORM_FEE_KEY} PlatformSetting row`);
  }
  return row;
}

/** Awaits a call expected to reject and returns what it threw, so the error can be inspected. */
async function captureRejection(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (thrown: unknown) {
    return thrown;
  }
  throw new Error('expected the call to reject, but it resolved');
}

beforeEach(async () => {
  await deleteFeeSetting();
});

afterAll(async () => {
  await deleteFeeSetting();
  await testDb.$disconnect();
});

describe('getPlatformFeeBps', () => {
  it('falls back to 1500 basis points when the setting row is absent', async () => {
    expect(PLATFORM_FEE_KEY).toBe('platform_fee_bps');
    await expect(
      testDb.platformSetting.findUnique({ where: { key: PLATFORM_FEE_KEY } }),
    ).resolves.toBeNull();

    await expect(getPlatformFeeBps()).resolves.toBe(1500);
  });

  const acceptedStoredValues: Array<[string, number]> = [
    ['1200', 1200],
    ['0', 0],
    ['5000', 5000],
  ];

  it.each(acceptedStoredValues)(
    'parses the stored value %j as %d basis points',
    async (storedValue, expectedBps) => {
      await createPlatformSetting({ value: storedValue });

      await expect(getPlatformFeeBps()).resolves.toBe(expectedBps);
    },
  );

  const corruptStoredValues: string[] = [
    '15.5',
    '-100',
    'abc',
    '',
    ' 1500',
    '5001',
    '9007199254740992',
  ];

  it.each(corruptStoredValues)(
    'throws a plain Error for the corrupt stored value %j without echoing it',
    async (storedValue) => {
      await createPlatformSetting({ value: storedValue });

      const thrown = await captureRejection(getPlatformFeeBps());

      expect(thrown).toBeInstanceOf(Error);
      // A corrupt setting is a server fault for the error boundary, not a domain RangeError.
      expect(thrown).not.toBeInstanceOf(RangeError);
      expect((thrown as Error).message).toBe(UNREADABLE_MESSAGE);
    },
  );
});

describe('updatePlatformFeeBps', () => {
  it('creates the setting row when absent, records no acting user and returns the value', async () => {
    const before = Date.now();

    const returned = await updatePlatformFeeBps(1200);
    expect(returned).toBe(1200);

    const row = await readFeeSetting();
    expect(row.value).toBe('1200');
    expect(row.updatedById).toBeNull();
    expect(row.updatedAt).toBeInstanceOf(Date);
    expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('updates the existing row with the new value, the acting administrator and a fresh timestamp', async () => {
    const originalUpdatedAt = new Date('2020-01-01T00:00:00.000Z');
    await createPlatformSetting({ value: '1500', updatedAt: originalUpdatedAt });
    const admin = await createUser({ role: 'ADMIN' });

    const returned = await updatePlatformFeeBps(2500, admin.id);
    expect(returned).toBe(2500);

    const row = await readFeeSetting();
    expect(row.value).toBe('2500');
    expect(row.updatedById).toBe(admin.id);
    expect(row.updatedAt.getTime()).toBeGreaterThan(originalUpdatedAt.getTime());
  });

  it('round-trips every accepted value through the string column', async () => {
    for (const bps of [0, 1500, 5000]) {
      await expect(updatePlatformFeeBps(bps)).resolves.toBe(bps);
      await expect(getPlatformFeeBps()).resolves.toBe(bps);
    }
  });

  const rejectedFiniteValues: Array<[number, string]> = [
    [-1, 'an integer outside the accepted range'],
    [5001, 'an integer outside the accepted range'],
    [9007199254740992, 'an integer outside the accepted range'],
    [1500.5, 'a fractional number'],
  ];

  it.each(rejectedFiniteValues)(
    'rejects %s with a RangeError that names the class and never echoes the value',
    async (bps, expectedClass) => {
      const thrown = await captureRejection(updatePlatformFeeBps(bps));

      expect(thrown).toBeInstanceOf(RangeError);
      const message = (thrown as RangeError).message;
      expect(message).toContain('bps must be a safe integer between 0 and 5000 inclusive');
      expect(message).toContain(`received ${expectedClass}`);
      expect(message).not.toContain(String(bps));
      await expect(
        testDb.platformSetting.findUnique({ where: { key: PLATFORM_FEE_KEY } }),
      ).resolves.toBeNull();
    },
  );

  const rejectedNonFiniteValues: Array<[number, string]> = [
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [Number.NEGATIVE_INFINITY, '-Infinity'],
  ];

  it.each(rejectedNonFiniteValues)(
    'rejects %s with a RangeError before the database is touched',
    async (bps, expectedClass) => {
      const thrown = await captureRejection(updatePlatformFeeBps(bps));

      expect(thrown).toBeInstanceOf(RangeError);
      const message = (thrown as RangeError).message;
      expect(message).toContain('bps must be a safe integer between 0 and 5000 inclusive');
      // For these three the refusal names the numeric class itself, which is the only way to
      // say what was wrong with the value.
      expect(message).toContain(`received ${expectedClass}`);
      await expect(
        testDb.platformSetting.findUnique({ where: { key: PLATFORM_FEE_KEY } }),
      ).resolves.toBeNull();
    },
  );
});
