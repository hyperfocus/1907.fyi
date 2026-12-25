import { connectStorageEmulator, getStorage, type FirebaseStorage } from 'firebase/storage';
import { getFirebaseApp } from './client';
import { FIREBASE_USE_EMULATORS, getFirebasePublicConfig } from './config';

let storage: FirebaseStorage | undefined;

/**
 * The SDK retries network failures for two minutes (ten for uploads) before reporting them. A
 * browser blocking a response, such as a bucket without a CORS policy, looks like a network failure,
 * so an administrator would wait that long with no answer. Shorter limits surface the error.
 */
export const STORAGE_OPERATION_RETRY_MS = 20_000;
export const STORAGE_UPLOAD_RETRY_MS = 60_000;

/** Cloud Storage for leadership portraits. Kept out of `client.ts` so other pages never load it. */
export function getFirebaseStorage(): FirebaseStorage | null {
  const app = getFirebaseApp();
  if (!app || !getFirebasePublicConfig()?.storageBucket) return null;
  if (!storage) {
    storage = getStorage(app);
    storage.maxOperationRetryTime = STORAGE_OPERATION_RETRY_MS;
    storage.maxUploadRetryTime = STORAGE_UPLOAD_RETRY_MS;
    if (FIREBASE_USE_EMULATORS) connectStorageEmulator(storage, '127.0.0.1', 9199);
  }
  return storage;
}
