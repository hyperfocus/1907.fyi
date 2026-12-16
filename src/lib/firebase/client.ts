import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  getAuth,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore';
import { getFirebasePublicConfig, shouldUseFirebaseEmulators } from './config';

let app: FirebaseApp | undefined;
let auth: Auth | undefined;
let db: Firestore | undefined;
let emulatorsConnected = false;
let persistenceReady: Promise<void> | undefined;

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

export async function ensureAuthPersistence(): Promise<Auth | null> {
  const instance = getFirebaseAuth();
  if (!instance) return null;
  if (!persistenceReady) {
    persistenceReady = setPersistence(instance, browserLocalPersistence).then(() => undefined);
  }
  await persistenceReady;
  return instance;
}

function connectEmulatorsIfNeeded(authInstance: Auth, firestoreInstance: Firestore): void {
  if (emulatorsConnected || !shouldUseFirebaseEmulators()) return;
  connectAuthEmulator(authInstance, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(firestoreInstance, '127.0.0.1', 8080);
  emulatorsConnected = true;
}
