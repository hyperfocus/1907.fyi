import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { authorizeTick, verifyGoogleOidc } from './auth.js';
import { loadConfig, OPS_CONTROL_PATH, type HttpMode, type NotificationsConfig } from './config.js';
import type { FcmMessage } from './fcm.js';
import { createApp, start } from './index.js';
import { createMemoryDb } from './memory-db.js';
import { runTick } from './processor.js';
import { sendCurrentDeviceTest, TEST_PUSH_DAILY_LIMIT } from './test-push.js';

const verifyIdToken = vi.hoisted(() => vi.fn());
vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    verifyIdToken = verifyIdToken;
  },
}));

const AUDIENCE = 'https://notifications.example.run.app';
const SCHEDULER = 'notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com';
const DEVICE = 'a'.repeat(40);
const OTHER_DEVICE = 'b'.repeat(40);
const TEST_PUSH_PATHS = ['/v1/test-push', '/v1/test-push/', '/notifications/v1/test-push', '/notifications/v1/test-push/'];
const TICK_PATHS = ['/v1/tick', '/v1/tick/', '/V1/TICK', '/notifications/v1/tick', '/notifications/v1/tick/'];

const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
const PRODUCTION = [
  ['container image', { NODE_ENV: 'production' }],
  ['Cloud Run service', { K_SERVICE: 'notifications-api' }],
  ['Cloud Run revision', { K_REVISION: 'notifications-api-00001-abc' }],
] as const;

function config(overrides: Partial<NotificationsConfig> = {}): NotificationsConfig {
  return {
    projectId: 'fyi-7fa4a',
    dryRun: false,
    killSwitch: false,
    maxDeliveriesPerTick: 50,
    maxReconcileBatch: 40,
    leaseSeconds: 90,
    region: '',
    authMode: 'oidc',
    httpMode: 'processor',
    testSecret: null,
    oidcAudience: AUDIENCE,
    oidcEmail: SCHEDULER,
    port: 0,
    leaseOwner: 'tester',
    ...overrides,
  };
}

const servers: Server[] = [];

afterEach(async () => {
  verifyIdToken.mockReset();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))));
});

async function listen(app: ReturnType<typeof createApp>): Promise<string> {
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected a TCP port');
  return `http://127.0.0.1:${address.port}`;
}

describe('fail-closed HTTP service modes', () => {
  describe.each(PRODUCTION)('production marked by the %s', (_label, marker) => {
    it.each(['', '  ', 'combined', 'Member', 'PROCESSOR', 'member,processor', 'all', 'processor;member'])(
      'refuses to start with mode %j',
      (mode) => {
        expect(() => loadConfig(env({ ...marker, NOTIFICATIONS_HTTP_MODE: mode }))).toThrow(/NOTIFICATIONS_HTTP_MODE/);
        expect(() => start(env({ ...marker, NOTIFICATIONS_HTTP_MODE: mode }))).toThrow(/NOTIFICATIONS_HTTP_MODE/);
      },
    );

    it('refuses to start when the mode is missing', () => {
      expect(() => start(env({ ...marker }))).toThrow(/NOTIFICATIONS_HTTP_MODE/);
    });

    it.each(['test', 'EMULATOR'])('refuses %s authentication, so combined mode cannot be unlocked', (authMode) => {
      for (const mode of ['combined', 'processor', 'member']) {
        expect(() => start(env({ ...marker, NOTIFICATIONS_AUTH_MODE: authMode, NOTIFICATIONS_HTTP_MODE: mode }))).toThrow(
          /NOTIFICATIONS_AUTH_MODE/,
        );
      }
    });

    it('accepts only the two explicit production modes', () => {
      expect(loadConfig(env({ ...marker, NOTIFICATIONS_HTTP_MODE: 'member' }))).toMatchObject({ httpMode: 'member', authMode: 'oidc' });
      expect(loadConfig(env({ ...marker, NOTIFICATIONS_HTTP_MODE: 'processor' }))).toMatchObject({
        httpMode: 'processor',
        authMode: 'oidc',
      });
    });
  });

  it('allows combined only when the environment is explicitly local, test or emulator', () => {
    expect(() => loadConfig(env({}))).toThrow(/NOTIFICATIONS_HTTP_MODE/);
    expect(() => loadConfig(env({ NOTIFICATIONS_HTTP_MODE: 'combined' }))).toThrow(/combined requires/);
    expect(() => loadConfig(env({ NOTIFICATIONS_AUTH_MODE: 'test' }))).toThrow(/NOTIFICATIONS_HTTP_MODE/);
    for (const authMode of ['test', 'EMULATOR']) {
      expect(loadConfig(env({ NOTIFICATIONS_AUTH_MODE: authMode, NOTIFICATIONS_HTTP_MODE: 'combined' })).httpMode).toBe('combined');
    }
  });

  it('refuses to build an application from an invalid configuration object', () => {
    const build = (overrides: Partial<NotificationsConfig>) => () =>
      createApp({ config: config(overrides), runTick: async () => Promise.reject(new Error('unused')) });
    expect(build({ httpMode: undefined as unknown as HttpMode })).toThrow(/Refusing to start/);
    expect(build({ httpMode: 'public' as HttpMode })).toThrow(/Refusing to start/);
    expect(build({ httpMode: 'combined', authMode: 'oidc' })).toThrow(/Refusing to start/);
  });

  it('never registers a tick route in member mode, even for a valid scheduler token', async () => {
    const tick = vi.fn();
    const verifyOidc = vi.fn(async () => true);
    const base = await listen(createApp({ config: config({ httpMode: 'member' }), runTick: tick, verifyOidc }));
    for (const path of TICK_PATHS) {
      for (const method of ['POST', 'GET', 'PUT']) {
        const response = await fetch(`${base}${path}`, { method, headers: { authorization: 'Bearer scheduler-token' } });
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
    expect(verifyOidc).not.toHaveBeenCalled();
    expect(tick).not.toHaveBeenCalled();
    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ mode: 'member' });
  });

  it('never registers a test-push route in processor mode', async () => {
    const sendTestPush = vi.fn(async () => ({ status: 200, body: { ok: true } }));
    const base = await listen(createApp({ config: config(), runTick: vi.fn(), sendTestPush }));
    for (const path of TEST_PUSH_PATHS) {
      const response = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: 'Bearer member-token' } });
      expect(response.status, path).toBe(404);
    }
    expect(sendTestPush).not.toHaveBeenCalled();
    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ mode: 'processor' });
  });
});

describe('fail-closed scheduler OIDC', () => {
  it.each([
    ['audience', { oidcAudience: null }],
    ['blank audience', { oidcAudience: '  ' }],
    ['service account', { oidcEmail: null }],
    ['blank service account', { oidcEmail: '' }],
    ['audience and service account', { oidcAudience: null, oidcEmail: null }],
  ])('rejects every tick when the expected %s is missing', async (_label, overrides) => {
    const verifyOidc = vi.fn(async () => true);
    expect(await authorizeTick({ authorization: 'Bearer token', config: config(overrides), verifyOidc })).toBe(false);
    expect(verifyOidc).not.toHaveBeenCalled();

    const tick = vi.fn();
    const base = await listen(createApp({ config: config(overrides), runTick: tick, verifyOidc }));
    const response = await fetch(`${base}/v1/tick`, { method: 'POST', headers: { authorization: 'Bearer token' } });
    expect(response.status).toBe(401);
    expect(tick).not.toHaveBeenCalled();
  });

  it('always checks the audience and accepts only the scheduler account', async () => {
    const payload = (email: string, iss = 'https://accounts.google.com') => ({ getPayload: () => ({ email, iss }) });
    verifyIdToken.mockResolvedValue(payload(SCHEDULER));
    expect(await authorizeTick({ authorization: 'Bearer token', config: config() })).toBe(true);
    expect(verifyIdToken).toHaveBeenCalledWith({ idToken: 'token', audience: AUDIENCE });

    verifyIdToken.mockResolvedValue(payload('notifications-deploy@fyi-7fa4a.iam.gserviceaccount.com'));
    expect(await authorizeTick({ authorization: 'Bearer token', config: config() })).toBe(false);
    verifyIdToken.mockResolvedValue(payload(SCHEDULER, 'https://securetoken.google.com/fyi-7fa4a'));
    expect(await authorizeTick({ authorization: 'Bearer token', config: config() })).toBe(false);
    verifyIdToken.mockRejectedValue(new Error('Wrong recipient, payload audience != requiredAudience'));
    expect(await authorizeTick({ authorization: 'Bearer token', config: config() })).toBe(false);
  });

  it('never calls the Google verifier without both expected values', async () => {
    expect(await verifyGoogleOidc('token', '', SCHEDULER)).toBe(false);
    expect(await verifyGoogleOidc('token', AUDIENCE, '')).toBe(false);
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
});

describe('public member API controls', () => {
  const uuid = (index: number) => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;

  function setup(overrides: Partial<NotificationsConfig> = {}, extra: Record<string, Record<string, unknown>> = {}) {
    const db = createMemoryDb({
      'users/scott/notificationPreferences/settings': {
        masterEnabled: true,
        pushOptIn: true,
        quietHours: { enabled: false, startMinute: 1260, endMinute: 420 },
      },
      [`users/scott/notificationDevices/${DEVICE}`]: { token: 'scott-fcm', deliveryAuth: 'cd'.repeat(32), enabled: true },
      [`users/other/notificationDevices/${OTHER_DEVICE}`]: { token: 'other-fcm', deliveryAuth: 'ef'.repeat(32), enabled: true },
      ...extra,
    });
    const sends: FcmMessage[] = [];
    const fcm = {
      send: async (message: FcmMessage) => {
        sends.push(message);
        return 'id';
      },
    };
    const clock = { now: new Date('2026-06-15T15:00:00.000Z') };
    const memberConfig = config({ httpMode: 'member', ...overrides });
    const app = createApp({
      config: memberConfig,
      runTick: () => runTick({ db, fcm, config: memberConfig }),
      sendTestPush: (input) =>
        sendCurrentDeviceTest({
          db,
          fcm,
          config: memberConfig,
          ...input,
          now: clock.now,
          verifyIdToken: async (token) => {
            if (token !== 'scott-token') throw new Error('invalid');
            return { uid: 'scott' };
          },
        }),
    });
    const post = async (base: string, body: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`${base}/notifications/v1/test-push/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://1907.fyi', ...headers },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as { error?: string } };
    };
    return { app, sends, clock, post };
  }

  const signedIn = { 'x-1907-firebase-authorization': 'Bearer scott-token' };

  it('rejects unauthenticated and invalid sessions on every test-push path', async () => {
    const { app, sends } = setup();
    const base = await listen(app);
    for (const path of TEST_PUSH_PATHS) {
      for (const headers of [{}, { authorization: 'Bearer forged' }, { authorization: 'Basic abc' }]) {
        const response = await fetch(`${base}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers } as Record<string, string>,
          body: JSON.stringify({ deviceId: DEVICE, requestId: uuid(1) }),
        });
        expect(response.status, path).toBe(401);
      }
    }
    expect(sends).toEqual([]);
  });

  it('enforces ownership, replay, interval and daily limits through the public route', async () => {
    const { app, sends, clock, post } = setup();
    const base = await listen(app);

    expect((await post(base, { deviceId: OTHER_DEVICE, requestId: uuid(0) }, signedIn)).body.error).toBe('device_ineligible');
    expect(sends).toEqual([]);

    expect((await post(base, { deviceId: DEVICE, requestId: uuid(1) }, signedIn)).status).toBe(200);
    expect((await post(base, { deviceId: DEVICE, requestId: uuid(2) }, signedIn)).body.error).toBe('rate_limited');
    clock.now = new Date(clock.now.getTime() + 61_000);
    expect((await post(base, { deviceId: DEVICE, requestId: uuid(1) }, signedIn)).body.error).toBe('replayed');

    for (let index = 2; index <= TEST_PUSH_DAILY_LIMIT; index += 1) {
      expect((await post(base, { deviceId: DEVICE, requestId: uuid(100 + index) }, signedIn)).status).toBe(200);
      clock.now = new Date(clock.now.getTime() + 61_000);
    }
    expect((await post(base, { deviceId: DEVICE, requestId: uuid(999) }, signedIn)).body.error).toBe('daily_limit');
    expect(sends).toHaveLength(TEST_PUSH_DAILY_LIMIT);
    expect(new Set(sends.map((message) => message.token))).toEqual(new Set(['scott-fcm']));
  });

  it.each([
    ['environment dry run', { dryRun: true }, {}, 'dry_run'],
    ['stored dry run', {}, { [OPS_CONTROL_PATH]: { dryRun: true } }, 'dry_run'],
    ['environment kill switch', { killSwitch: true }, {}, 'kill_switch'],
    ['stored kill switch', {}, { [OPS_CONTROL_PATH]: { killSwitch: true } }, 'kill_switch'],
  ])('refuses a signed-in send during %s', async (_label, overrides, extra, error) => {
    const { app, sends, post } = setup(overrides, extra);
    const result = await post(await listen(app), { deviceId: DEVICE, requestId: uuid(1) }, signedIn);
    expect(result).toMatchObject({ status: 503, body: { error } });
    expect(sends).toEqual([]);
  });
});
