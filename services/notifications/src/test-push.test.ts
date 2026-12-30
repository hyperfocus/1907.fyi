import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { NotificationsConfig } from './config.js';
import type { FcmAdapter, FcmMessage } from './fcm.js';
import { createApp } from './index.js';
import { createMemoryDb } from './memory-db.js';
import { sendCurrentDeviceTest } from './test-push.js';

const NOW = new Date('2026-06-15T15:00:00.000Z');
const DEVICE = 'a'.repeat(40);

function config(overrides: Partial<NotificationsConfig> = {}): NotificationsConfig {
  return {
    projectId: 'fyi-7fa4a',
    dryRun: false,
    killSwitch: false,
    maxDeliveriesPerTick: 50,
    maxReconcileBatch: 40,
    leaseSeconds: 90,
    region: '',
    authMode: 'test',
    httpMode: 'combined',
    testSecret: 'test-secret',
    oidcAudience: null,
    oidcEmail: null,
    port: 0,
    leaseOwner: 'tester',
    ...overrides,
  };
}

function adapter(send?: FcmAdapter['send']): { fcm: FcmAdapter; sends: FcmMessage[] } {
  const sends: FcmMessage[] = [];
  return {
    sends,
    fcm: {
      async send(message) {
        if (send) return send(message);
        sends.push({ ...message });
        return 'id';
      },
    },
  };
}

function dbFor(uid: string, extra: Record<string, Record<string, unknown>> = {}) {
  return createMemoryDb({
    [`users/${uid}/notificationPreferences/settings`]: {
      masterEnabled: true,
      pushOptIn: true,
      quietHours: { enabled: false, startMinute: 21 * 60, endMinute: 7 * 60 },
    },
    [`users/${uid}/notificationDevices/${DEVICE}`]: {
      token: 'fcm-token-do-not-return',
      deliveryAuth: 'cd'.repeat(32),
      enabled: true,
    },
    ...extra,
  });
}

describe('current-device test push', () => {
  it('sends only to the authenticated member current device and writes an inbox row', async () => {
    const db = dbFor('scott');
    const { fcm, sends } = adapter();
    const result = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: DEVICE,
      requestId: '11111111-1111-4111-8111-111111111111',
      now: NOW,
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(result.status).toBe(200);
    expect(result.body.accepted).toBe(true);
    expect(JSON.stringify(result.body)).not.toContain('fcm-token');
    expect(sends).toHaveLength(1);
    expect(sends[0]?.token).toBe('fcm-token-do-not-return');
    const inbox = await db.query({ collection: 'users/scott/notifications' });
    expect(inbox).toHaveLength(1);
    expect(inbox[0]?.data.type).toBe('device_test');
  });

  it('rejects another account device, preview origins, quiet hours, and rate limits repeats', async () => {
    const db = dbFor('scott', {
      'users/other/notificationDevices/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb': {
        token: 'other-token',
        deliveryAuth: 'ef'.repeat(32),
        enabled: true,
      },
    });
    const { fcm, sends } = adapter();
    const isolated = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: 'b'.repeat(40),
      requestId: '22222222-2222-4222-8222-222222222222',
      now: NOW,
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(isolated.status).toBe(409);
    expect(sends).toHaveLength(0);

    const preview = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://fyi-7fa4a--preview.web.app',
      deviceId: DEVICE,
      requestId: '11111111-1111-4111-8111-111111111111',
      now: NOW,
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(preview.status).toBe(403);

    const quietDb = dbFor('scott', {
      'users/scott/notificationPreferences/settings': {
        masterEnabled: true,
        pushOptIn: true,
        quietHours: { enabled: true, startMinute: 0, endMinute: 23 * 60 + 59 },
      },
    });
    const quiet = await sendCurrentDeviceTest({
      db: quietDb,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: DEVICE,
      requestId: '11111111-1111-4111-8111-111111111111',
      now: NOW,
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(quiet.body.error).toBe('quiet_hours');

    const first = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: DEVICE,
      requestId: '11111111-1111-4111-8111-111111111111',
      now: NOW,
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(first.status).toBe(200);
    const second = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: DEVICE,
      requestId: '33333333-3333-4333-8333-333333333333',
      now: new Date(NOW.getTime() + 10_000),
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(second.status).toBe(429);

    const replay = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: DEVICE,
      requestId: '11111111-1111-4111-8111-111111111111',
      now: new Date(NOW.getTime() + 70_000),
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(replay.status).toBe(409);
    expect(replay.body.error).toBe('replayed');
  });

  it('removes an expired registration and does not claim device receipt', async () => {
    const db = dbFor('scott');
    const { fcm } = adapter(async () => {
      const error = new Error('gone') as Error & { code: string };
      error.code = 'messaging/registration-token-not-registered';
      throw error;
    });
    const result = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config(),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: DEVICE,
      requestId: '11111111-1111-4111-8111-111111111111',
      now: NOW,
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(result.body.error).toBe('registration_expired');
    expect(result.body.accepted).toBe(false);
    expect(await db.get(`users/scott/notificationDevices/${DEVICE}`)).toBeNull();
  });

  it('refuses dry run and missing authentication', async () => {
    const db = dbFor('scott');
    const { fcm } = adapter();
    const dry = await sendCurrentDeviceTest({
      db,
      fcm,
      config: config({ dryRun: true }),
      authorization: 'Bearer scott-token',
      origin: 'https://1907.fyi',
      deviceId: DEVICE,
      requestId: '11111111-1111-4111-8111-111111111111',
      now: NOW,
      verifyIdToken: async () => ({ uid: 'scott' }),
    });
    expect(dry.body.error).toBe('dry_run');

    const servers: Server[] = [];
    const app = createApp({
      config: config(),
      runTick: async () => {
        throw new Error('tick should not run');
      },
      sendTestPush: (input) =>
        sendCurrentDeviceTest({
          db,
          fcm,
          config: config({ dryRun: true }),
          ...input,
          verifyIdToken: async () => ({ uid: 'scott' }),
        }),
    });
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected port');
    const denied = await fetch(`http://127.0.0.1:${address.port}/v1/test-push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: DEVICE, requestId: '11111111-1111-4111-8111-111111111111' }),
    });
    expect(denied.status).toBe(401);

    const hostingPath = await fetch(`http://127.0.0.1:${address.port}/notifications/v1/test-push/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer google-identity-token',
        'X-1907-Firebase-Authorization': 'Bearer scott-token',
      },
      body: JSON.stringify({ deviceId: DEVICE, requestId: '44444444-4444-4444-8444-444444444444' }),
    });
    expect(hostingPath.status).toBe(503);
    expect(((await hostingPath.json()) as { error?: string }).error).toBe('dry_run');

    const tickViaHosting = await fetch(`http://127.0.0.1:${address.port}/notifications/v1/tick`, { method: 'POST' });
    expect(tickViaHosting.status).toBe(404);
    await Promise.all(servers.map((item) => new Promise((resolve) => item.close(() => resolve(undefined)))));
  });
});

afterEach(() => undefined);
