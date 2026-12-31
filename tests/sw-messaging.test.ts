import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';

type SwTestApi = {
  isValidFirebaseConfig: (config: unknown) => boolean;
  sanitizeNotificationHref: (value: unknown) => string | null;
  isPrivatePath: (pathname: string) => boolean;
  pushDedupeKey: (payload: Record<string, unknown>) => string;
  showPushNotification: (payload: Record<string, unknown>) => Promise<unknown>;
  initFirebaseMessaging: (config: unknown) => void;
  ensureFirebaseMessagingReady: () => Promise<boolean>;
  payloadAuthorizedForDisplay: (payload: Record<string, unknown>) => Promise<boolean>;
  messagingInitialized: boolean;
  firebaseScriptsLoaded: boolean;
  deliveryAuthMemory: string | null | undefined;
  setDeliveryAuthMemory: (value: string | null | undefined) => void;
  seedStaleDeliveryAuthMemory: (value: string | null) => void;
  forceDeliveryAuthReadFailure: (enabled: boolean) => void;
  resetDedupe: () => void;
  resetMessagingState: () => void;
};

const VALID_CONFIG = {
  apiKey: 'k',
  projectId: 'p',
  appId: 'a',
  messagingSenderId: '1',
  authDomain: 'x',
  storageBucket: 'x',
};

const DELIVERY_AUTH = 'ab'.repeat(32);

function fcmPayload(overrides: Record<string, unknown> = {}) {
  return {
    from: '123456789',
    data: {
      title: 'Reminder',
      body: 'Starts in 15 minutes',
      href: '/account/notifications/',
      deliveryKey: 'delivery-1',
      deliveryAuth: DELIVERY_AUTH,
      ...overrides,
    },
  };
}

function loadWorkerHarness(options?: {
  importScriptsThrows?: boolean;
  fetchConfig?: Record<string, unknown> | null;
  fetchOk?: boolean;
  deferConfig?: boolean;
}) {
  const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
  const notifications: Array<{ title: string; options: Record<string, unknown> }> = [];
  const listeners = new Map<string, (event: Record<string, unknown>) => void>();
  let resolveDeferredConfig: ((config: Record<string, unknown> | null) => void) | null = null;
  let deferredConfigPromise: Promise<Record<string, unknown> | null> | null = null;

  if (options?.deferConfig) {
    deferredConfigPromise = new Promise((resolveConfig) => {
      resolveDeferredConfig = resolveConfig;
    });
  }

  const selfObj: Record<string, unknown> = {
    addEventListener: vi.fn((type: string, handler: (event: Record<string, unknown>) => void) => {
      listeners.set(type, handler);
    }),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(), matchAll: vi.fn(async () => []), openWindow: vi.fn() },
    registration: {
      showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => {
        notifications.push({ title, options });
      }),
    },
    location: { origin: 'https://1907.fyi' },
    firebase: undefined,
  };

  const importScripts = vi.fn(() => {
    if (options?.importScriptsThrows) throw new Error('importScripts failed');
    selfObj.firebase = {
      apps: [],
      initializeApp: vi.fn(),
      messaging: () => ({
        onBackgroundMessage: vi.fn((handler: (payload: unknown) => void) => {
          selfObj.__bgHandler = handler;
        }),
      }),
    };
  });

  const context = {
    self: selfObj,
    importScripts,
    caches: {
      open: vi.fn(),
      keys: vi.fn(async () => []),
      match: vi.fn(),
      delete: vi.fn(),
    },
    fetch: vi.fn(async () => {
      if (options?.deferConfig && deferredConfigPromise) {
        const config = await deferredConfigPromise;
        return {
          ok: Boolean(config),
          json: async () => config,
        };
      }
      return {
        ok: options?.fetchOk !== false && options?.fetchConfig !== null,
        json: async () => options?.fetchConfig ?? null,
      };
    }),
    Response,
    URL,
    setTimeout,
    clearTimeout,
    console,
  };

  vm.createContext(context);
  Object.assign(selfObj, { importScripts });
  vm.runInContext(source, context);

  const api = selfObj.__1907SwTest as SwTestApi;

  async function dispatchPush(payload: Record<string, unknown> | null): Promise<void> {
    const handler = listeners.get('push');
    if (!handler) throw new Error('push listener missing');
    const pending: Promise<unknown>[] = [];
    const event = {
      data:
        payload === null
          ? null
          : {
              json: () => payload,
            },
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise);
      },
    };
    handler(event);
    await Promise.all(pending);
  }

  async function dispatchActivate(): Promise<void> {
    const handler = listeners.get('activate');
    if (!handler) throw new Error('activate listener missing');
    const pending: Promise<unknown>[] = [];
    handler({
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise);
      },
    });
    await Promise.all(pending);
  }

  function dispatchMessage(data: Record<string, unknown>): void {
    const handler = listeners.get('message');
    if (!handler) throw new Error('message listener missing');
    handler({ data, waitUntil: () => undefined });
  }

  function enrollDeliveryAuth(auth = DELIVERY_AUTH): void {
    api.setDeliveryAuthMemory(auth);
  }

  return {
    api,
    notifications,
    importScripts,
    selfObj,
    listeners,
    dispatchPush,
    dispatchActivate,
    dispatchMessage,
    enrollDeliveryAuth,
    resolveDeferredConfig: (config: Record<string, unknown> | null) => {
      resolveDeferredConfig?.(config);
    },
  };
}

describe('service worker messaging behavior', () => {
  beforeEach(() => {
    delete (globalThis as { firebase?: unknown }).firebase;
  });

  it('loads Firebase compat scripts synchronously during worker evaluation', () => {
    const { importScripts, api } = loadWorkerHarness();
    expect(importScripts).toHaveBeenCalled();
    expect(api.firebaseScriptsLoaded).toBe(true);
    const calls = importScripts.mock.calls.length;
    api.initFirebaseMessaging(VALID_CONFIG);
    expect(importScripts.mock.calls.length).toBe(calls);
    expect(api.messagingInitialized).toBe(true);
  });

  it('cold restart: enrolled device displays first data-only FCM push after deferred config', async () => {
    const { api, notifications, dispatchPush, resolveDeferredConfig, enrollDeliveryAuth } = loadWorkerHarness({
      deferConfig: true,
    });
    enrollDeliveryAuth();
    const first = dispatchPush(fcmPayload());
    // Display must win the race against deferred Messaging init (auth check is async).
    for (let spin = 0; spin < 30 && notifications.length === 0; spin += 1) {
      await Promise.resolve();
    }
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.title).toBe('Reminder');
    expect(api.messagingInitialized).toBe(false);

    resolveDeferredConfig(VALID_CONFIG);
    await first;
    expect(api.messagingInitialized).toBe(true);
    expect(notifications).toHaveLength(1);

    await dispatchPush(fcmPayload({ deliveryKey: 'delivery-2', title: 'Second' }));
    expect(notifications).toHaveLength(2);
    expect(notifications[1]?.title).toBe('Second');
  });

  it('suppresses delayed push after logout clears delivery authorization', async () => {
    const { notifications, dispatchPush, dispatchMessage, enrollDeliveryAuth } = loadWorkerHarness({
      fetchConfig: VALID_CONFIG,
    });
    enrollDeliveryAuth();
    await dispatchPush(fcmPayload());
    expect(notifications).toHaveLength(1);

    // Logout / account replacement invalidates local auth immediately.
    dispatchMessage({ type: '1907:CLEAR_DELIVERY_AUTH' });
    await dispatchPush(fcmPayload({ deliveryKey: 'after-logout', title: 'For account A' }));
    expect(notifications).toHaveLength(1);
  });

  it('suppresses push when durable auth was cleared even if memory still holds the old value', async () => {
    const { api, notifications, dispatchPush } = loadWorkerHarness({
      fetchConfig: VALID_CONFIG,
    });
    // Another tab cleared IndexedDB; this worker still has a stale memory mirror.
    api.seedStaleDeliveryAuthMemory(DELIVERY_AUTH);
    await dispatchPush(fcmPayload({ deliveryKey: 'stale-memory', title: 'Should not show' }));
    expect(notifications).toHaveLength(0);
  });

  it('fails closed on IndexedDB read failure even with stale memory credentials', async () => {
    const { api, notifications, dispatchPush, enrollDeliveryAuth } = loadWorkerHarness({
      fetchConfig: VALID_CONFIG,
    });
    enrollDeliveryAuth();
    api.forceDeliveryAuthReadFailure(true);
    await dispatchPush(fcmPayload({ deliveryKey: 'idb-fail', title: 'Should not show' }));
    expect(notifications).toHaveLength(0);

    api.forceDeliveryAuthReadFailure(false);
    await dispatchPush(fcmPayload({ deliveryKey: 'idb-recovered', title: 'Recovered' }));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.title).toBe('Recovered');
  });

  it('suppresses push with missing or mismatched deliveryAuth', async () => {
    const { notifications, dispatchPush, enrollDeliveryAuth } = loadWorkerHarness({
      fetchConfig: VALID_CONFIG,
    });
    enrollDeliveryAuth();
    await dispatchPush(fcmPayload({ deliveryAuth: undefined, title: 'Missing auth' }));
    await dispatchPush(fcmPayload({ deliveryAuth: 'cd'.repeat(32), title: 'Wrong auth' }));
    expect(notifications).toHaveLength(0);
  });

  it('warm worker: authorized push displays exactly once with background handler', async () => {
    const { api, notifications, dispatchPush, dispatchActivate, selfObj, enrollDeliveryAuth } = loadWorkerHarness({
      fetchConfig: VALID_CONFIG,
    });
    enrollDeliveryAuth();
    await dispatchActivate();
    expect(api.messagingInitialized).toBe(true);

    await dispatchPush(fcmPayload());
    expect(notifications).toHaveLength(1);

    const bg = selfObj.__bgHandler as ((payload: unknown) => void) | undefined;
    expect(bg).toBeTypeOf('function');
    await Promise.resolve(bg?.(fcmPayload()));
    expect(notifications).toHaveLength(1);
  });

  it('foreground config path: open-tab FCM_CONFIG init then authorized push displays once', async () => {
    const { api, notifications, dispatchPush, dispatchMessage, selfObj, enrollDeliveryAuth } = loadWorkerHarness({
      fetchConfig: null,
      fetchOk: false,
    });
    enrollDeliveryAuth();
    dispatchMessage({ type: '1907:FCM_CONFIG', config: VALID_CONFIG });
    expect(api.messagingInitialized).toBe(true);

    await dispatchPush(fcmPayload());
    const bg = selfObj.__bgHandler as ((payload: unknown) => void) | undefined;
    await Promise.resolve(bg?.(fcmPayload()));
    expect(notifications).toHaveLength(1);
  });

  it('missing Firebase config still displays when delivery auth matches', async () => {
    const { api, notifications, dispatchPush, enrollDeliveryAuth } = loadWorkerHarness({
      fetchConfig: null,
      fetchOk: false,
    });
    enrollDeliveryAuth();
    await dispatchPush(fcmPayload());
    expect(api.messagingInitialized).toBe(false);
    expect(notifications).toHaveLength(1);
  });

  it('shows the color icon once, with a separate badge silhouette', async () => {
    const { notifications, dispatchPush, enrollDeliveryAuth } = loadWorkerHarness({ fetchConfig: VALID_CONFIG });
    enrollDeliveryAuth();
    await dispatchPush(fcmPayload());
    const options = notifications[0]?.options;
    expect(options?.icon).toBe('/icons/icon-192.png');
    expect(options?.badge).toBe('/icons/notification-badge-96.png');
    expect(options).not.toHaveProperty('image');
    expect(options).toMatchObject({ body: 'Starts in 15 minutes', data: { href: '/account/notifications/' } });
    for (const file of [options?.icon, options?.badge]) {
      expect(existsSync(resolve(process.cwd(), `public${String(file)}`)), String(file)).toBe(true);
    }
  });

  it('preserves same-origin click href sanitization and private path policy', () => {
    const { api } = loadWorkerHarness();
    expect(api.sanitizeNotificationHref('/account/notifications/')).toBe('/account/notifications/');
    expect(api.sanitizeNotificationHref('https://evil.example/')).toBeNull();
    expect(api.isPrivatePath('/account/notifications/')).toBe(true);
    expect(api.isPrivatePath('/calendar/')).toBe(false);
  });

  it('registers install, activate, fetch, push, notificationclick, and message listeners at startup', () => {
    const { selfObj } = loadWorkerHarness();
    const types = (selfObj.addEventListener as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
    expect(types).toEqual(
      expect.arrayContaining(['install', 'activate', 'fetch', 'push', 'notificationclick', 'message']),
    );
  });
});
