import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDurablePushDeliveryAuthForTests,
  createPushDeliveryAuth,
  discardPushDeliveryAuthMemory,
  installPushDeliveryAuthFailingTestStore,
  installPushDeliveryAuthTestStore,
  installPushDeliveryAuthUnavailableTestStore,
  invalidatePushDeliveryAuth,
  isValidPushDeliveryAuth,
  payloadMatchesPushDeliveryAuth,
  readPushDeliveryAuth,
  refreshPushDeliveryAuthFromDurable,
  resetPushDeliveryAuthMemoryForTests,
  setPushDeliveryAuthMemoryForTests,
  uninstallPushDeliveryAuthTestStore,
  writePushDeliveryAuth,
} from '../src/lib/firebase/push-delivery-auth';

beforeEach(() => {
  installPushDeliveryAuthTestStore();
});

afterEach(() => {
  uninstallPushDeliveryAuthTestStore();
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
    const authA = 'ab'.repeat(32);
    await writePushDeliveryAuth(authA);

    await clearDurablePushDeliveryAuthForTests();
    setPushDeliveryAuthMemoryForTests(authA);

    expect(await readPushDeliveryAuth()).toBe(authA);
    expect(await payloadMatchesPushDeliveryAuth(authA)).toBe(false);

    discardPushDeliveryAuthMemory();
    expect(await refreshPushDeliveryAuthFromDurable()).toBeNull();
    expect(await payloadMatchesPushDeliveryAuth(authA)).toBe(false);
  });

  it('cross-tab: refresh does not clear a newer account enrollment in durable store', async () => {
    const authB = 'cd'.repeat(32);
    await writePushDeliveryAuth(authB);
    setPushDeliveryAuthMemoryForTests('ab'.repeat(32));
    discardPushDeliveryAuthMemory();
    expect(await refreshPushDeliveryAuthFromDurable()).toBe(authB);
    expect(await payloadMatchesPushDeliveryAuth(authB)).toBe(true);
    expect(await payloadMatchesPushDeliveryAuth('ab'.repeat(32))).toBe(false);
  });

  it('fails closed when IndexedDB is unavailable even with stale memory credentials', async () => {
    const authA = 'ab'.repeat(32);
    await writePushDeliveryAuth(authA);
    setPushDeliveryAuthMemoryForTests(authA);

    installPushDeliveryAuthUnavailableTestStore();
    expect(await payloadMatchesPushDeliveryAuth(authA)).toBe(false);
    expect(await refreshPushDeliveryAuthFromDurable()).toBeNull();
  });

  it('fails closed when durable read throws (IndexedDB transaction/read failure)', async () => {
    const authA = 'ab'.repeat(32);
    await writePushDeliveryAuth(authA);
    setPushDeliveryAuthMemoryForTests(authA);

    installPushDeliveryAuthFailingTestStore();
    expect(await payloadMatchesPushDeliveryAuth(authA)).toBe(false);
    expect(await refreshPushDeliveryAuthFromDurable()).toBeNull();
  });

  it('recovers and authorizes again after durable storage is restored', async () => {
    const auth = 'ab'.repeat(32);
    await writePushDeliveryAuth(auth);

    installPushDeliveryAuthFailingTestStore();
    expect(await payloadMatchesPushDeliveryAuth(auth)).toBe(false);

    installPushDeliveryAuthTestStore();
    await writePushDeliveryAuth(auth);
    expect(await payloadMatchesPushDeliveryAuth(auth)).toBe(true);
  });

  it('production path without test store fails closed when IndexedDB is missing', async () => {
    uninstallPushDeliveryAuthTestStore();
    setPushDeliveryAuthMemoryForTests('ab'.repeat(32));
    // No indexedDB in Node unit harness → openDb returns null → fail closed.
    expect(await refreshPushDeliveryAuthFromDurable()).toBeNull();
    expect(await payloadMatchesPushDeliveryAuth('ab'.repeat(32))).toBe(false);
  });
});
