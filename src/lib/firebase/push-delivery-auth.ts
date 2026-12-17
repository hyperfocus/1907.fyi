/**
 * Opaque push delivery authorization for recipient-bound display.
 * Stored in IndexedDB so the service worker can read it without open tabs.
 * Never includes account UIDs or other personal identifiers.
 */

export const PUSH_DELIVERY_AUTH_DB = '1907-fyi-push';
export const PUSH_DELIVERY_AUTH_STORE = 'delivery';
export const PUSH_DELIVERY_AUTH_KEY = 'auth';
export const PUSH_DELIVERY_AUTH_LENGTH = 64;

/** In-memory mirror for the page process (SW has its own). */
let memoryAuth: string | null | undefined;

/**
 * Test-only durable substitute. Never consulted unless explicitly installed by tests.
 * Production never falls back to cached credentials when IndexedDB fails.
 */
type TestDurableStore = {
  read: () => Promise<string | null>;
  write: (value: string) => Promise<void>;
  clear: () => Promise<void>;
};

let testDurableStore: TestDurableStore | null = null;

export function createPushDeliveryAuth(): string {
  const bytes = new Uint8Array(PUSH_DELIVERY_AUTH_LENGTH / 2);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function isValidPushDeliveryAuth(value: unknown): value is string {
  return typeof value === 'string' && value.length === PUSH_DELIVERY_AUTH_LENGTH && /^[a-f0-9]+$/i.test(value);
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(PUSH_DELIVERY_AUTH_DB, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(PUSH_DELIVERY_AUTH_STORE)) {
          db.createObjectStore(PUSH_DELIVERY_AUTH_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      // Fail closed: open failure is not "use cache".
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Read durable authorization. Fail closed on missing IndexedDB, open failure,
 * transaction failure, or read error — never authorize from a prior cache.
 */
async function readDurablePushDeliveryAuth(): Promise<string | null> {
  if (testDurableStore) {
    try {
      return await testDurableStore.read();
    } catch {
      return null;
    }
  }

  const db = await openDb();
  // Fail closed: unavailable IndexedDB or open failure never authorizes from cache.
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PUSH_DELIVERY_AUTH_STORE, 'readonly');
      tx.onabort = () => resolve(null);
      tx.onerror = () => resolve(null);
      const request = tx.objectStore(PUSH_DELIVERY_AUTH_STORE).get(PUSH_DELIVERY_AUTH_KEY);
      request.onsuccess = () => {
        resolve(isValidPushDeliveryAuth(request.result) ? request.result : null);
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Drop the in-memory mirror so the next read consults IndexedDB.
 * Does not write or clear durable storage — safe on cross-tab auth transitions
 * where another tab may already hold a newer enrollment.
 */
export function discardPushDeliveryAuthMemory(): void {
  memoryAuth = undefined;
}

/**
 * Re-read durable authorization into the memory mirror.
 * Use after observing an external sign-out or account change.
 */
export async function refreshPushDeliveryAuthFromDurable(): Promise<string | null> {
  memoryAuth = undefined;
  const value = await readDurablePushDeliveryAuth();
  memoryAuth = value;
  return value;
}

export async function readPushDeliveryAuth(): Promise<string | null> {
  if (memoryAuth !== undefined) return memoryAuth;
  const value = await readDurablePushDeliveryAuth();
  memoryAuth = value;
  return value;
}

export async function writePushDeliveryAuth(value: string): Promise<void> {
  if (!isValidPushDeliveryAuth(value)) return;
  memoryAuth = value;
  notifyServiceWorkerDeliveryAuth(value);

  if (testDurableStore) {
    await testDurableStore.write(value);
    return;
  }

  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(PUSH_DELIVERY_AUTH_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
      tx.objectStore(PUSH_DELIVERY_AUTH_STORE).put(value, PUSH_DELIVERY_AUTH_KEY);
    } catch {
      resolve();
    }
  });
}

/**
 * Invalidate local delivery authorization immediately — does not wait on network.
 * Clears memory first so concurrent foreground handlers suppress, then IndexedDB + SW.
 * Only call from the tab that owns logout/detach — not from observers of external sign-out.
 */
export function invalidatePushDeliveryAuth(): Promise<void> {
  memoryAuth = null;
  notifyServiceWorkerDeliveryAuth(null);
  return clearPushDeliveryAuthIdb();
}

async function clearPushDeliveryAuthIdb(): Promise<void> {
  if (testDurableStore) {
    await testDurableStore.clear();
    return;
  }
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(PUSH_DELIVERY_AUTH_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
      tx.objectStore(PUSH_DELIVERY_AUTH_STORE).delete(PUSH_DELIVERY_AUTH_KEY);
    } catch {
      resolve();
    }
  });
}

function notifyServiceWorkerDeliveryAuth(value: string | null): void {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker?.controller) return;
  try {
    navigator.serviceWorker.controller.postMessage(
      value
        ? { type: '1907:SET_DELIVERY_AUTH', deliveryAuth: value }
        : { type: '1907:CLEAR_DELIVERY_AUTH' },
    );
  } catch {
    // Controller may be mid-replace.
  }
}

/** Install an in-memory durable store for unit tests (isolated from production). */
export function installPushDeliveryAuthTestStore(): void {
  let value: string | null = null;
  testDurableStore = {
    read: async () => value,
    write: async (next) => {
      value = next;
    },
    clear: async () => {
      value = null;
    },
  };
}

/** Remove the test durable store so production fail-closed behavior is restored. */
export function uninstallPushDeliveryAuthTestStore(): void {
  testDurableStore = null;
}

/** Test helper: durable reads throw (caught → null), simulating IDB transaction/read failure. */
export function installPushDeliveryAuthFailingTestStore(): void {
  testDurableStore = {
    read: async () => {
      throw new Error('indexeddb read failed');
    },
    write: async () => undefined,
    clear: async () => undefined,
  };
}

/** Test helper: durable store unavailable / empty (IndexedDB open failure). */
export function installPushDeliveryAuthUnavailableTestStore(): void {
  testDurableStore = {
    read: async () => null,
    write: async () => undefined,
    clear: async () => undefined,
  };
}

/** Test helper: reset in-memory mirror between cases. */
export function resetPushDeliveryAuthMemoryForTests(): void {
  memoryAuth = undefined;
}

/** Test helper: seed only the in-memory mirror (simulates a stale cross-tab cache). */
export function setPushDeliveryAuthMemoryForTests(value: string | null | undefined): void {
  memoryAuth = value;
}

/** Test helper: clear durable store without touching memory (other-tab logout). */
export async function clearDurablePushDeliveryAuthForTests(): Promise<void> {
  await clearPushDeliveryAuthIdb();
}

/**
 * Validate payload auth against current durable authorization.
 * Always re-reads durable storage so a stale in-memory value cannot authorize display.
 * Storage failures fail closed (no match).
 */
export async function payloadMatchesPushDeliveryAuth(payloadAuth: unknown): Promise<boolean> {
  if (!isValidPushDeliveryAuth(payloadAuth)) return false;
  const local = await refreshPushDeliveryAuthFromDurable();
  return Boolean(local && local === payloadAuth);
}
