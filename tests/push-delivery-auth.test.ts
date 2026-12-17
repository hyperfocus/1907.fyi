import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearDurablePushDeliveryAuthForTests,
  createPushDeliveryAuth,
  discardPushDeliveryAuthMemory,
  invalidatePushDeliveryAuth,
  isValidPushDeliveryAuth,
  payloadMatchesPushDeliveryAuth,
  readPushDeliveryAuth,
  refreshPushDeliveryAuthFromDurable,
  resetPushDeliveryAuthMemoryForTests,
  setPushDeliveryAuthMemoryForTests,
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

  it('cross-tab: stale memoryAuth cannot authorize after durable store is cleared', async () => {
    // Tab 2 had an authorized foreground session for A.
    const authA = 'ab'.repeat(32);
    await writePushDeliveryAuth(authA);

    // Tab 1 signs A out and clears IndexedDB. Tab 2's memory mirror is still stale.
    await clearDurablePushDeliveryAuthForTests();
    setPushDeliveryAuthMemoryForTests(authA);

    // Tab 2 observes signed-out / B signs in; delayed A payload must not display.
    expect(await readPushDeliveryAuth()).toBe(authA); // stale memory hit
    expect(await payloadMatchesPushDeliveryAuth(authA)).toBe(false);

    discardPushDeliveryAuthMemory();
    expect(await refreshPushDeliveryAuthFromDurable()).toBeNull();
    expect(await payloadMatchesPushDeliveryAuth(authA)).toBe(false);
  });

  it('cross-tab: refresh does not clear a newer account enrollment in durable store', async () => {
    const authB = 'cd'.repeat(32);
    await writePushDeliveryAuth(authB);
    // Simulate Tab 2 still holding A's memory while durable already has B.
    setPushDeliveryAuthMemoryForTests('ab'.repeat(32));
    discardPushDeliveryAuthMemory();
    expect(await refreshPushDeliveryAuthFromDurable()).toBe(authB);
    expect(await payloadMatchesPushDeliveryAuth(authB)).toBe(true);
    expect(await payloadMatchesPushDeliveryAuth('ab'.repeat(32))).toBe(false);
  });
});
