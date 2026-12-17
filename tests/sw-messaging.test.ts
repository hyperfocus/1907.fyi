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
  messagingInitialized: boolean;
  firebaseScriptsLoaded: boolean;
  resetDedupe: () => void;
};

function loadWorkerHarness(options?: {
  importScriptsThrows?: boolean;
  fetchConfig?: Record<string, unknown> | null;
  fetchOk?: boolean;
}) {
  const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
  const notifications: Array<{ title: string; options: Record<string, unknown> }> = [];
  const selfObj: Record<string, unknown> = {
    addEventListener: vi.fn(),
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
    fetch: vi.fn(async () => ({
      ok: options?.fetchOk !== false,
      json: async () => options?.fetchConfig ?? null,
    })),
    Response,
    URL,
    setTimeout,
    clearTimeout,
    console,
  };

  vm.createContext(context);
  // Bind self to the context object graph.
  Object.assign(selfObj, { importScripts });
  vm.runInContext(source, context);

  const api = selfObj.__1907SwTest as SwTestApi;
  return { api, notifications, importScripts, selfObj, context };
}

describe('service worker messaging behavior', () => {
  beforeEach(() => {
    delete (globalThis as { firebase?: unknown }).firebase;
    delete (globalThis as { __bgHandler?: unknown }).__bgHandler;
  });

  it('loads Firebase compat scripts synchronously during worker evaluation', () => {
    const { importScripts, api } = loadWorkerHarness();
    expect(importScripts).toHaveBeenCalled();
    expect(api.firebaseScriptsLoaded).toBe(true);
    // Must not call importScripts again from init.
    const calls = importScripts.mock.calls.length;
    api.initFirebaseMessaging({
      apiKey: 'k',
      projectId: 'p',
      appId: 'a',
      messagingSenderId: '1',
      authDomain: 'x',
      storageBucket: 'x',
    });
    expect(importScripts.mock.calls.length).toBe(calls);
    expect(api.messagingInitialized).toBe(true);
  });

  it('shows exactly one notification when push and background handlers share a delivery key', async () => {
    const { api, notifications } = loadWorkerHarness();
    api.resetDedupe();
    const payload = {
      data: { title: 'Reminder', body: 'Soon', href: '/account/', deliveryKey: 'k1' },
      from: '123',
    };
    await api.showPushNotification(payload);
    await api.showPushNotification(payload);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.title).toBe('Reminder');
  });

  it('rejects missing Firebase config and keeps messaging uninitialized', () => {
    const { api } = loadWorkerHarness({ importScriptsThrows: true });
    expect(api.isValidFirebaseConfig({})).toBe(false);
    expect(api.isValidFirebaseConfig(null)).toBe(false);
    api.initFirebaseMessaging({ apiKey: '', projectId: 'p', appId: 'a', messagingSenderId: '1' });
    expect(api.messagingInitialized).toBe(false);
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
