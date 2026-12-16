import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  getAuth,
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

export function getFirebaseAuth(): Auth | null {
  const firebaseApp = getFirebaseApp();
  if (!firebaseApp) return null;
  if (!auth) {
    auth = getAuth(firebaseApp);
    connectEmulatorsIfNeeded(auth, getFirestore(firebaseApp));
  }
  return auth;
}

export function getFirestoreDb(): Firestore | null {
  const firebaseApp = getFirebaseApp();
  if (!firebaseApp) return null;
  if (!db) {
    db = getFirestore(firebaseApp);
    connectEmulatorsIfNeeded(getAuth(firebaseApp), db);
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
