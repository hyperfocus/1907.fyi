import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore';
import { FIREBASE_USE_EMULATORS, getFirebasePublicConfig } from './config';

let app: FirebaseApp | undefined;
let auth: Auth | undefined;
let db: Firestore | undefined;
let emulatorsConnected = false;
let persistenceReady: Promise<void> | undefined;
let persistFailArmed = false;

export function getFirebaseApp(): FirebaseApp | null {
  const config = getFirebasePublicConfig();
  if (!config) return null;
  if (!app) {
    app = getApps()[0] ?? initializeApp(config);
  }
  return app;
}

/**
 * Local storage is the primary store so `setPersistence(browserLocalPersistence)` is a no-op.
 * With the SDK default (IndexedDB first), every page load moved the signed-in user between
 * stores, and `setPersistence` deletes before it writes: leaving a page inside that gap signed
 * the member out. IndexedDB stays in the list only so a user stored there migrates (write, then
 * delete).
 */
function createAuth(firebaseApp: FirebaseApp): Auth {
  try {
    return initializeAuth(firebaseApp, {
      persistence: [browserLocalPersistence, indexedDBLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(firebaseApp);
  }
}

export function getFirebaseAuth(): Auth | null {
  const firebaseApp = getFirebaseApp();
  if (!firebaseApp) return null;
  if (!auth) {
    auth = createAuth(firebaseApp);
    connectEmulatorsIfNeeded(auth, getFirestore(firebaseApp));
  }
  return auth;
}

export function getFirestoreDb(): Firestore | null {
  const firebaseApp = getFirebaseApp();
  if (!firebaseApp) return null;
  if (!db) {
    const authInstance = getFirebaseAuth();
    db = getFirestore(firebaseApp);
    if (authInstance) connectEmulatorsIfNeeded(authInstance, db);
  }
  return db;
}

/**
 * Ensures Auth persistence is ready. Failed attempts clear the cached promise so
 * `retryAuthInitialization` / a later call can recover.
 */
export async function ensureAuthPersistence(): Promise<Auth | null> {
  const instance = getFirebaseAuth();
  if (!instance) return null;

  if (persistFailArmed) {
    persistFailArmed = false;
    persistenceReady = undefined;
    throw new Error('Simulated Auth persistence failure');
  }

  if (!persistenceReady) {
    const attempt = setPersistence(instance, browserLocalPersistence)
      .then(() => undefined)
      .catch((error: unknown) => {
        if (persistenceReady === attempt) persistenceReady = undefined;
        throw error;
      });
    persistenceReady = attempt;
  }

  await persistenceReady;
  return instance;
}

/** Clears cached Auth persistence so the next ensureAuthPersistence retries. */
export function resetAuthPersistencePromise(): void {
  persistenceReady = undefined;
}

/**
 * Emulator/browser-test only: next ensureAuthPersistence rejects once, then recovers on retry.
 */
export function armAuthPersistenceFailureForTests(): void {
  if (!FIREBASE_USE_EMULATORS) {
    throw new Error('Persistence failure arming is only available with PUBLIC_FIREBASE_USE_EMULATORS=true.');
  }
  persistFailArmed = true;
  persistenceReady = undefined;
}

function connectEmulatorsIfNeeded(authInstance: Auth, firestoreInstance: Firestore): void {
  if (emulatorsConnected || !FIREBASE_USE_EMULATORS) return;
  connectAuthEmulator(authInstance, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(firestoreInstance, '127.0.0.1', 8080);
  emulatorsConnected = true;
}
