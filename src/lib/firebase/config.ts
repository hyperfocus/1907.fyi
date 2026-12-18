export interface FirebasePublicConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

/**
 * Read each PUBLIC_FIREBASE_* key through a static `import.meta.env` property access.
 * Astro/Vite only inlines explicit references; dynamic `env[name]` lookups stay empty in builds.
 */
export function getFirebasePublicConfig(): FirebasePublicConfig | null {
  const apiKey = (import.meta.env.PUBLIC_FIREBASE_API_KEY ?? '').trim();
  const authDomain = (import.meta.env.PUBLIC_FIREBASE_AUTH_DOMAIN ?? '').trim();
  const projectId = (import.meta.env.PUBLIC_FIREBASE_PROJECT_ID ?? '').trim();
  const storageBucket = (import.meta.env.PUBLIC_FIREBASE_STORAGE_BUCKET ?? '').trim();
  const messagingSenderId = (import.meta.env.PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? '').trim();
  const appId = (import.meta.env.PUBLIC_FIREBASE_APP_ID ?? '').trim();

  if (!apiKey || !authDomain || !projectId || !appId) {
    return null;
  }

  return {
    apiKey,
    authDomain,
    projectId,
    storageBucket,
    messagingSenderId,
    appId,
  };
}

export function isFirebaseConfigured(): boolean {
  return getFirebasePublicConfig() !== null;
}

/**
 * Prefer this constant (not only the helper) at call sites that must be
 * tree-shaken out of production bundles when emulators are off.
 */
export const FIREBASE_USE_EMULATORS = import.meta.env.PUBLIC_FIREBASE_USE_EMULATORS === 'true';

/**
 * Organization operations (Phase B4) stay off unless a build sets this explicitly. Firestore rules
 * independently refuse every organization write until `organizationSettings/control.enabled` is true.
 */
export const ORGANIZATION_OPERATIONS_ENABLED = import.meta.env.PUBLIC_ORGANIZATION_OPERATIONS === 'true';

export function shouldUseFirebaseEmulators(): boolean {
  return FIREBASE_USE_EMULATORS;
}
