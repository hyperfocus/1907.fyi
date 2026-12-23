import { connectStorageEmulator, getStorage, type FirebaseStorage } from 'firebase/storage';
import { getFirebaseApp } from './client';
import { FIREBASE_USE_EMULATORS, getFirebasePublicConfig } from './config';

let storage: FirebaseStorage | undefined;

/** Cloud Storage for leadership portraits. Kept out of `client.ts` so other pages never load it. */
export function getFirebaseStorage(): FirebaseStorage | null {
  const app = getFirebaseApp();
  if (!app || !getFirebasePublicConfig()?.storageBucket) return null;
  if (!storage) {
    storage = getStorage(app);
    if (FIREBASE_USE_EMULATORS) connectStorageEmulator(storage, '127.0.0.1', 9199);
  }
  return storage;
}
