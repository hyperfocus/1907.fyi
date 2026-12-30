import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { authorizeTick } from './auth.js';
import { loadConfig, type NotificationsConfig } from './config.js';
import { createApp } from './index.js';
import type { TickSummary } from './processor.js';

const summary: TickSummary = {
  ok: true,
  killSwitch: false,
  dryRun: false,
  leasesRecovered: 0,
  registrationsReconciled: 0,
  savedItemsReconciled: 0,
  announcementsEnqueued: 0,
  announcementUsersPaged: 0,
  claimed: 0,
  delivered: 0,
  deferred: 0,
  suppressed: 0,
  duplicates: 0,
  failed: 0,
  dryRunRecorded: 0,
  cancelled: 0,
};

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

describe('tick authentication', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))));
  });

  it('accepts the test secret only in test mode and fails closed without one', async () => {
    expect(
      await authorizeTick({
        testSecretHeader: 'test-secret',
        config: config(),
      }),
    ).toBe(true);
    expect(
      await authorizeTick({
        testSecretHeader: 'nope',
        config: config(),
      }),
    ).toBe(false);
    expect(await authorizeTick({ testSecretHeader: 'test-secret', config: config({ testSecret: null }) })).toBe(false);
    expect(
      await authorizeTick({
        authorization: 'Bearer abc',
        config: config({ authMode: 'oidc' }),
        verifyOidc: async () => false,
      }),
    ).toBe(false);
    expect(
      await authorizeTick({
        authorization: 'Bearer abc',
        config: config({
          authMode: 'oidc',
          oidcAudience: 'https://notifications.example.run.app',
          oidcEmail: 'notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com',
        }),
        verifyOidc: async (_token, audience) => audience === 'https://notifications.example.run.app',
      }),
    ).toBe(true);
  });

  it('maps emulator auth mode and the default project', () => {
    const loaded = loadConfig({ NOTIFICATIONS_AUTH_MODE: 'EMULATOR', NOTIFICATIONS_HTTP_MODE: 'combined' } as NodeJS.ProcessEnv);
    expect(loaded.authMode).toBe('test');
    expect(loaded.projectId).toBe('fyi-7fa4a');
    expect(loaded.maxDeliveriesPerTick).toBe(50);
    expect(loaded.maxReconcileBatch).toBe(40);
    expect(loaded.leaseSeconds).toBe(90);
    expect(loaded.httpMode).toBe('combined');
    expect(loadConfig({ NOTIFICATIONS_HTTP_MODE: 'member' } as NodeJS.ProcessEnv).httpMode).toBe('member');
    expect(loadConfig({ NOTIFICATIONS_HTTP_MODE: 'processor' } as NodeJS.ProcessEnv).httpMode).toBe('processor');
  });

  it('serves health checks and rejects unauthenticated ticks', async () => {
    let calls = 0;
    const app = createApp({
      config: config(),
      runTick: async () => {
        calls += 1;
        return summary;
      },
    });
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected a TCP port');
    const base = `http://127.0.0.1:${address.port}`;

    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, commit: null, revision: null, mode: 'combined' });
    const reserved = await fetch(`${base}/healthz`);
    expect(reserved.status).toBe(200);

    const denied = await fetch(`${base}/v1/tick`, { method: 'POST' });
    expect(denied.status).toBe(401);
    expect(calls).toBe(0);

    const missing = await fetch(`${base}/v1/tick`);
    expect(missing.status).toBe(404);

    const allowed = await fetch(`${base}/v1/tick`, {
      method: 'POST',
      headers: { 'x-notification-test-secret': 'test-secret' },
    });
    expect(allowed.status).toBe(200);
    expect(calls).toBe(1);
  });

  it('keeps the public member service off the scheduler route', async () => {
    let calls = 0;
    const app = createApp({
      config: config({ httpMode: 'member' }),
      runTick: async () => {
        calls += 1;
        return summary;
      },
      sendTestPush: async () => ({ status: 401, body: { error: 'unauthenticated' } }),
    });
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected a TCP port');
    const base = `http://127.0.0.1:${address.port}`;

    const tick = await fetch(`${base}/v1/tick`, { method: 'POST' });
    expect(tick.status).toBe(404);
    expect(calls).toBe(0);

    const testPush = await fetch(`${base}/notifications/v1/test-push/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'a'.repeat(40), requestId: '11111111-1111-4111-8111-111111111111' }),
    });
    expect(testPush.status).toBe(401);
  });

  it('keeps the private processor off the member test-push route', async () => {
    const app = createApp({
      config: config({ httpMode: 'processor' }),
      runTick: async () => summary,
      sendTestPush: async () => ({ status: 200, body: { ok: true } }),
    });
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected a TCP port');
    const base = `http://127.0.0.1:${address.port}`;

    const testPush = await fetch(`${base}/notifications/v1/test-push/`, { method: 'POST' });
    expect(testPush.status).toBe(404);
    const tick = await fetch(`${base}/v1/tick`, { method: 'POST' });
    expect(tick.status).toBe(401);
  });
});
