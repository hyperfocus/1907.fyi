/**
 * Dedicated Firebase web config for browser integration tests.
 * Always targets the demo emulator project and ignores production repository variables.
 */

export const BROWSER_EMULATOR_PROJECT_ID = 'demo-1907-fyi';

export const browserEmulatorFirebaseEnv = Object.freeze({
  PUBLIC_FIREBASE_API_KEY: 'demo-browser-test-api-key',
  PUBLIC_FIREBASE_AUTH_DOMAIN: 'localhost',
  PUBLIC_FIREBASE_PROJECT_ID: BROWSER_EMULATOR_PROJECT_ID,
  PUBLIC_FIREBASE_STORAGE_BUCKET: 'demo-1907-fyi.appspot.com',
  PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
  PUBLIC_FIREBASE_APP_ID: '1:1234567890:web:browser-emulator',
  // Not a usable key. Without it, CI builds took the production key and local builds had none.
  PUBLIC_FIREBASE_VAPID_KEY: `B${'A'.repeat(86)}`,
  PUBLIC_FIREBASE_USE_EMULATORS: 'true',
  // B5a browser coverage exercises organization screens against emulators only.
  PUBLIC_ORGANIZATION_OPERATIONS: 'true',
});

export function assertBrowserEmulatorIsolation(env = process.env) {
  const projectId = env.PUBLIC_FIREBASE_PROJECT_ID;
  const useEmulators = env.PUBLIC_FIREBASE_USE_EMULATORS;
  if (projectId !== BROWSER_EMULATOR_PROJECT_ID) {
    throw new Error(
      `Browser tests must use project ${BROWSER_EMULATOR_PROJECT_ID}; got ${projectId || '(empty)'}`,
    );
  }
  if (useEmulators !== 'true') {
    throw new Error('Browser tests require PUBLIC_FIREBASE_USE_EMULATORS=true');
  }
  if (env.FIRESTORE_EMULATOR_HOST && env.FIREBASE_AUTH_EMULATOR_HOST) {
    return;
  }
  // Allowed before emulators:exec injects hosts; callers that need hosts assert separately.
}

/**
 * Build an env object that overwrites any production PUBLIC_FIREBASE_* values.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [baseEnv]
 * @returns {NodeJS.ProcessEnv}
 */
export function withBrowserEmulatorEnv(baseEnv = process.env) {
  const ignored = [];
  for (const key of Object.keys(browserEmulatorFirebaseEnv)) {
    if (baseEnv[key] && baseEnv[key] !== browserEmulatorFirebaseEnv[key]) {
      ignored.push(`${key}=${baseEnv[key]}`);
    }
  }
  if (ignored.length) {
    console.log(`Ignoring production Firebase env for browser tests: ${ignored.join(', ')}`);
  }
  return {
    ...baseEnv,
    ...browserEmulatorFirebaseEnv,
  };
}
