import { readFileSync } from 'node:fs';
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
  messagingInitialized: boolean;
  firebaseScriptsLoaded: boolean;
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

const FCM_PAYLOAD = {
  from: '123456789',
  data: {
    title: 'Reminder',
    body: 'Starts in 15 minutes',
    href: '/account/notifications/',
    deliveryKey: 'delivery-1',
  },
};

function loadWorkerHarness(options?: {
  importScriptsThrows?: boolean;
  fetchConfig?: Record<string, unknown> | null;
  fetchOk?: boolean;
  /** When set, config fetch waits until the returned resolve is called. */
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

  function dispatchFcmConfig(config: Record<string, unknown>): void {
    const handler = listeners.get('message');
    if (!handler) throw new Error('message listener missing');
    handler({ data: { type: '1907:FCM_CONFIG', config } });
  }

  return {
    api,
    notifications,
    importScripts,
    selfObj,
    listeners,
    dispatchPush,
    dispatchActivate,
    dispatchFcmConfig,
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

  it('cold restart: first data-only FCM push displays after deferred config load', async () => {
    const { api, notifications, dispatchPush, resolveDeferredConfig } = loadWorkerHarness({
      deferConfig: true,
    });
    // Fresh worker: no activate. First push arrives before messaging init.
    const first = dispatchPush(FCM_PAYLOAD);
    // Allow the push handler to reach ensureFirebaseMessagingReady's fetch.
    await Promise.resolve();
    await Promise.resolve();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.title).toBe('Reminder');

    resolveDeferredConfig(VALID_CONFIG);
    await first;
    expect(api.messagingInitialized).toBe(true);
    expect(notifications).toHaveLength(1);

    await dispatchPush({
      ...FCM_PAYLOAD,
      data: { ...FCM_PAYLOAD.data, deliveryKey: 'delivery-2', title: 'Second' },
    });
    expect(notifications).toHaveLength(2);
    expect(notifications[1]?.title).toBe('Second');
  });

  it('warm worker: push still displays exactly once when messaging is already initialized', async () => {
    const { api, notifications, dispatchPush, dispatchActivate, selfObj } = loadWorkerHarness({
      fetchConfig: VALID_CONFIG,
    });
    await dispatchActivate();
    expect(api.messagingInitialized).toBe(true);

    await dispatchPush(FCM_PAYLOAD);
    expect(notifications).toHaveLength(1);

    // Firebase background handler on a warm worker must not create a second notification.
    const bg = selfObj.__bgHandler as ((payload: unknown) => void) | undefined;
    expect(bg).toBeTypeOf('function');
    await Promise.resolve(bg?.(FCM_PAYLOAD));
    expect(notifications).toHaveLength(1);
  });

  it('foreground config path: open-tab FCM_CONFIG init then push displays once', async () => {
    const { api, notifications, dispatchPush, dispatchFcmConfig, selfObj } = loadWorkerHarness({
      fetchConfig: null,
      fetchOk: false,
    });
    dispatchFcmConfig(VALID_CONFIG);
    expect(api.messagingInitialized).toBe(true);

    await dispatchPush(FCM_PAYLOAD);
    const bg = selfObj.__bgHandler as ((payload: unknown) => void) | undefined;
    await Promise.resolve(bg?.(FCM_PAYLOAD));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.options?.data).toEqual({ href: '/account/notifications/' });
  });

  it('missing config: still displays from the push payload without messaging init', async () => {
    const { api, notifications, dispatchPush } = loadWorkerHarness({
      fetchConfig: null,
      fetchOk: false,
    });
    await dispatchPush(FCM_PAYLOAD);
    expect(api.messagingInitialized).toBe(false);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.title).toBe('Reminder');
  });

  it('duplicate prevention across push and background handlers sharing a delivery key', async () => {
    const { notifications, dispatchPush, dispatchActivate, selfObj } = loadWorkerHarness({
      fetchConfig: VALID_CONFIG,
    });
    await dispatchActivate();
    await dispatchPush(FCM_PAYLOAD);
    const bg = selfObj.__bgHandler as ((payload: unknown) => void) | undefined;
    await Promise.resolve(bg?.(FCM_PAYLOAD));
    await Promise.resolve(bg?.(FCM_PAYLOAD));
    expect(notifications).toHaveLength(1);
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
