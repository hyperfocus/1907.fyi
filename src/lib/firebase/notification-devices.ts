import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { deviceDocumentId, detectPlatform, fingerprintToken } from '../notifications/devices';
import { describeUserAgent } from '../notifications/device-state';
import type { NotificationDeviceDoc } from '../notifications/types';
import { assertOperationalMutationsAllowed } from './write-env';
import { getFirestoreDb } from './client';
import {
  createPushDeliveryAuth,
  isValidPushDeliveryAuth,
  writePushDeliveryAuth,
} from './push-delivery-auth';
import {
  currentOwnerMutationGeneration,
  rememberPushTokenOwner,
  ownerMutationStillCurrent,
} from './push-token-local';

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function devicesCollection(uid: string) {
  return collection(db(), 'users', uid, 'notificationDevices');
}

function parseDevice(id: string, data: Record<string, unknown>): NotificationDeviceDoc | null {
  if (typeof data.token !== 'string' || !data.token) return null;
  if (typeof data.tokenFingerprint !== 'string' || !data.tokenFingerprint) return null;
  if (!isValidPushDeliveryAuth(data.deliveryAuth)) return null;
  return {
    id,
    tokenFingerprint: data.tokenFingerprint,
    token: data.token,
    deliveryAuth: data.deliveryAuth,
    enabled: data.enabled !== false,
    label: typeof data.label === 'string' ? data.label : '',
    userAgent: typeof data.userAgent === 'string' ? data.userAgent : '',
    platform: typeof data.platform === 'string' ? data.platform : 'unknown',
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    lastSeenAt: data.lastSeenAt ?? null,
  };
}

export async function listNotificationDevices(uid: string): Promise<NotificationDeviceDoc[]> {
  const snap = await getDocs(query(devicesCollection(uid), orderBy('updatedAt', 'desc')));
  return snap.docs
    .map((row) => parseDevice(row.id, row.data() as Record<string, unknown>))
    .filter((row): row is NotificationDeviceDoc => Boolean(row));
}

export async function upsertNotificationDevice(input: {
  uid: string;
  token: string;
  label?: string;
  enabled?: boolean;
  /**
   * When set, the local owner marker is written only if this generation is still
   * current after Firestore awaits — prevents a stale enrollment from claiming
   * the browser token after logout or account replacement.
   */
  ownerMutationGeneration?: number;
}): Promise<NotificationDeviceDoc> {
  assertOperationalMutationsAllowed('Notification device');
  const expectedOwnerGen =
    typeof input.ownerMutationGeneration === 'number'
      ? input.ownerMutationGeneration
      : currentOwnerMutationGeneration();
  const tokenFingerprint = await fingerprintToken(input.token);
  if (!ownerMutationStillCurrent(expectedOwnerGen)) {
    throw new Error('Push device enrollment was superseded by a newer account change.');
  }
  const id = deviceDocumentId(tokenFingerprint);
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const platform = detectPlatform(userAgent);
  const ref = doc(db(), 'users', input.uid, 'notificationDevices', id);
  const existing = await getDoc(ref);
  if (!ownerMutationStillCurrent(expectedOwnerGen)) {
    throw new Error('Push device enrollment was superseded by a newer account change.');
  }
  const existingAuth = existing.exists() ? existing.data()?.deliveryAuth : null;
  const deliveryAuth = isValidPushDeliveryAuth(existingAuth) ? existingAuth : createPushDeliveryAuth();
  const shared = {
    tokenFingerprint,
    token: input.token,
    deliveryAuth,
    enabled: input.enabled !== false,
    label: input.label?.trim() || describeUserAgent(userAgent, platform),
    userAgent: userAgent.slice(0, 400),
    platform,
    updatedAt: serverTimestamp(),
    lastSeenAt: serverTimestamp(),
  };

  if (existing.exists()) {
    await updateDoc(ref, shared);
  } else {
    await setDoc(ref, {
      ...shared,
      createdAt: serverTimestamp(),
    });
  }

  if (!ownerMutationStillCurrent(expectedOwnerGen)) {
    throw new Error('Push device enrollment was superseded by a newer account change.');
  }
  rememberPushTokenOwner(input.uid, tokenFingerprint);
  await writePushDeliveryAuth(deliveryAuth);

  return {
    id,
    tokenFingerprint,
    token: input.token,
    deliveryAuth,
    enabled: shared.enabled,
    label: shared.label,
    userAgent: shared.userAgent,
    platform,
    createdAt: existing.exists() ? (existing.data()?.createdAt ?? new Date()) : new Date(),
    updatedAt: new Date(),
    lastSeenAt: new Date(),
  };
}

export async function setNotificationDeviceEnabled(
  uid: string,
  deviceId: string,
  enabled: boolean,
): Promise<void> {
  assertOperationalMutationsAllowed('Notification device');
  await updateDoc(doc(db(), 'users', uid, 'notificationDevices', deviceId), {
    enabled,
    updatedAt: serverTimestamp(),
    lastSeenAt: serverTimestamp(),
  });
}

export async function removeNotificationDevice(uid: string, deviceId: string): Promise<void> {
  assertOperationalMutationsAllowed('Notification device');
  await deleteDoc(doc(db(), 'users', uid, 'notificationDevices', deviceId));
}

export async function removeNotificationDeviceByToken(uid: string, token: string): Promise<void> {
  const tokenFingerprint = await fingerprintToken(token);
  await removeNotificationDevice(uid, deviceDocumentId(tokenFingerprint));
}
