import { describe, expect, it } from 'vitest';
import {
  BROWSER_EMULATOR_PROJECT_ID,
  assertBrowserEmulatorIsolation,
  browserEmulatorFirebaseEnv,
  withBrowserEmulatorEnv,
} from '../scripts/emulator-browser-env.mjs';

describe('browser emulator env isolation', () => {
  it('forces demo-1907-fyi over production repository variables', () => {
    const env = withBrowserEmulatorEnv({
      PUBLIC_FIREBASE_PROJECT_ID: 'fyi-7fa4a',
      PUBLIC_FIREBASE_API_KEY: 'prod-key',
      PUBLIC_FIREBASE_VAPID_KEY: 'prod-vapid-key',
      PUBLIC_FIREBASE_USE_EMULATORS: 'false',
      PATH: '/usr/bin',
    } as NodeJS.ProcessEnv);

    expect(env.PUBLIC_FIREBASE_PROJECT_ID).toBe(BROWSER_EMULATOR_PROJECT_ID);
    expect(env.PUBLIC_FIREBASE_API_KEY).toBe(browserEmulatorFirebaseEnv.PUBLIC_FIREBASE_API_KEY);
    expect(env.PUBLIC_FIREBASE_VAPID_KEY).toBe(browserEmulatorFirebaseEnv.PUBLIC_FIREBASE_VAPID_KEY);
    expect(env.PUBLIC_FIREBASE_USE_EMULATORS).toBe('true');
    expect(env.PATH).toBe('/usr/bin');
  });

  it('rejects non-emulator isolation', () => {
    expect(() =>
      assertBrowserEmulatorIsolation({
        PUBLIC_FIREBASE_PROJECT_ID: 'fyi-7fa4a',
        PUBLIC_FIREBASE_USE_EMULATORS: 'true',
      }),
    ).toThrow(/demo-1907-fyi/);

    expect(() =>
      assertBrowserEmulatorIsolation({
        PUBLIC_FIREBASE_PROJECT_ID: BROWSER_EMULATOR_PROJECT_ID,
        PUBLIC_FIREBASE_USE_EMULATORS: 'false',
      }),
    ).toThrow(/USE_EMULATORS/);
  });
});
