import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPushDeliveryAuth,
  invalidatePushDeliveryAuth,
  isValidPushDeliveryAuth,
  payloadMatchesPushDeliveryAuth,
  readPushDeliveryAuth,
  resetPushDeliveryAuthMemoryForTests,
  writePushDeliveryAuth,
} from '../src/lib/firebase/push-delivery-auth';

afterEach(() => {
  resetPushDeliveryAuthMemoryForTests();
  vi.restoreAllMocks();
});

describe('push delivery authorization', () => {
  it('creates opaque 64-char hex secrets without account identifiers', () => {
    const auth = createPushDeliveryAuth();
    expect(isValidPushDeliveryAuth(auth)).toBe(true);
    expect(auth).toHaveLength(64);
    expect(auth).not.toMatch(/uid|user|@/i);
  });

  it('matches only the currently enrolled opaque auth', async () => {
    const auth = 'ab'.repeat(32);
    await writePushDeliveryAuth(auth);
    expect(await payloadMatchesPushDeliveryAuth(auth)).toBe(true);
    expect(await payloadMatchesPushDeliveryAuth('cd'.repeat(32))).toBe(false);
    expect(await payloadMatchesPushDeliveryAuth(null)).toBe(false);
    expect(await payloadMatchesPushDeliveryAuth(undefined)).toBe(false);
  });

  it('invalidates immediately so delayed messages after logout are suppressed', async () => {
    const auth = 'ab'.repeat(32);
    await writePushDeliveryAuth(auth);
    expect(await readPushDeliveryAuth()).toBe(auth);

    await invalidatePushDeliveryAuth();

    expect(await readPushDeliveryAuth()).toBeNull();
    expect(await payloadMatchesPushDeliveryAuth(auth)).toBe(false);
  });
});
