import { doc, getDoc, serverTimestamp, setDoc, type Firestore } from 'firebase/firestore';
import {
  PREFERENCES_DOC_ID,
  defaultNotificationPreferences,
  parseNotificationPreferences,
  preferencesWritePayload,
} from '../notifications/preferences';
import type { NotificationPreferences } from '../notifications/types';
import { assertOperationalMutationsAllowed } from './write-env';
import { getFirestoreDb } from './client';

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function preferencesRef(uid: string) {
  return doc(db(), 'users', uid, 'notificationPreferences', PREFERENCES_DOC_ID);
}

export async function getNotificationPreferences(uid: string): Promise<NotificationPreferences> {
  const snap = await getDoc(preferencesRef(uid));
  if (!snap.exists()) return defaultNotificationPreferences();
  return parseNotificationPreferences(snap.data() as Record<string, unknown>);
}

export async function saveNotificationPreferences(
  uid: string,
  prefs: NotificationPreferences,
): Promise<NotificationPreferences> {
  assertOperationalMutationsAllowed('Notification preference');
  const payload = {
    ...preferencesWritePayload(prefs),
    updatedAt: serverTimestamp(),
  };
  await setDoc(preferencesRef(uid), payload, { merge: true });
  return parseNotificationPreferences({ ...payload, updatedAt: new Date() });
}

export async function resetNotificationPreferences(uid: string): Promise<NotificationPreferences> {
  return saveNotificationPreferences(uid, defaultNotificationPreferences());
}
