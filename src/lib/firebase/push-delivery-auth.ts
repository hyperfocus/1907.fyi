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
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function readPushDeliveryAuth(): Promise<string | null> {
  if (memoryAuth !== undefined) return memoryAuth;
  const db = await openDb();
  if (!db) {
    memoryAuth = null;
    return null;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PUSH_DELIVERY_AUTH_STORE, 'readonly');
      const request = tx.objectStore(PUSH_DELIVERY_AUTH_STORE).get(PUSH_DELIVERY_AUTH_KEY);
      request.onsuccess = () => {
        const value = isValidPushDeliveryAuth(request.result) ? request.result : null;
        memoryAuth = value;
        resolve(value);
      };
      request.onerror = () => {
        memoryAuth = null;
        resolve(null);
      };
    } catch {
      memoryAuth = null;
      resolve(null);
    }
  });
}

export async function writePushDeliveryAuth(value: string): Promise<void> {
  if (!isValidPushDeliveryAuth(value)) return;
  memoryAuth = value;
  notifyServiceWorkerDeliveryAuth(value);
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(PUSH_DELIVERY_AUTH_STORE, 'readwrite');
      tx.objectStore(PUSH_DELIVERY_AUTH_STORE).put(value, PUSH_DELIVERY_AUTH_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Invalidate local delivery authorization immediately — does not wait on network.
 * Clears memory first so concurrent foreground handlers suppress, then IndexedDB + SW.
 */
export function invalidatePushDeliveryAuth(): Promise<void> {
  memoryAuth = null;
  notifyServiceWorkerDeliveryAuth(null);
  return clearPushDeliveryAuthIdb();
}

async function clearPushDeliveryAuthIdb(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(PUSH_DELIVERY_AUTH_STORE, 'readwrite');
      tx.objectStore(PUSH_DELIVERY_AUTH_STORE).delete(PUSH_DELIVERY_AUTH_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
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

/** Test helper: reset in-memory mirror between cases. */
export function resetPushDeliveryAuthMemoryForTests(): void {
  memoryAuth = undefined;
}

export async function payloadMatchesPushDeliveryAuth(
  payloadAuth: unknown,
): Promise<boolean> {
  if (!isValidPushDeliveryAuth(payloadAuth)) return false;
  const local = await readPushDeliveryAuth();
  return Boolean(local && local === payloadAuth);
}
