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
        config: config({ authMode: 'oidc', oidcAudience: 'https://notifications.example.run.app' }),
        verifyOidc: async (_token, audience) => audience === 'https://notifications.example.run.app',
      }),
    ).toBe(true);
  });

  it('maps emulator auth mode and the default project', () => {
    const loaded = loadConfig({ NOTIFICATIONS_AUTH_MODE: 'EMULATOR' } as NodeJS.ProcessEnv);
    expect(loaded.authMode).toBe('test');
    expect(loaded.projectId).toBe('fyi-7fa4a');
    expect(loaded.maxDeliveriesPerTick).toBe(50);
    expect(loaded.maxReconcileBatch).toBe(40);
    expect(loaded.leaseSeconds).toBe(90);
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
    expect(await health.json()).toEqual({ ok: true, commit: null, revision: null });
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
});
