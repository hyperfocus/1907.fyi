import { fingerprintToken } from '../notifications/devices';
import {
  getFcmRegistrationToken,
  resetMessagingClient,
  revokeFcmRegistrationToken,
} from './messaging';
import { removeNotificationDeviceByToken } from './notification-devices';
import {
  clearPendingPushDetach,
  clearPushTokenOwner,
  readPendingPushDetach,
  readPushTokenOwner,
  rememberPendingPushDetach,
  rememberPushTokenOwner,
} from './push-token-local';
import { operationalMutationsAllowed } from './write-env';

export { rememberPushTokenOwner, clearPushTokenOwner, readPushTokenOwner } from './push-token-local';

/**
 * Completes a detach that failed while offline or mid-sign-out. Safe to call on
 * every session bootstrap. Token revoke runs immediately; Firestore deletes still
 * need the previous uid's auth and wait until that uid signs in again when required.
 */
export async function flushPendingPushDetach(): Promise<void> {
  const pending = readPendingPushDetach();
  if (!pending?.uid) return;

  try {
    await revokeFcmRegistrationToken();
  } catch {
    // Continue attempting Firestore cleanup.
  }

  if (!operationalMutationsAllowed()) return;

  try {
    if (pending.token) {
      await removeNotificationDeviceByToken(pending.uid, pending.token);
    }
    clearPendingPushDetach();
    const owner = readPushTokenOwner();
    if (owner?.uid === pending.uid) clearPushTokenOwner();
  } catch {
    // Keep pending for a later retry when the network or rules allow it.
  }
}

/**
 * Detach this browser's FCM token from the signed-in account so a later
 * account on a shared device does not inherit push delivery.
 *
 * Order: capture identifiers → mark pending detach → delete Firestore device →
 * revoke FCM token → clear messaging client. Pending state covers offline logout.
 */
export async function detachCurrentDeviceFromAccount(uid: string | null | undefined): Promise<void> {
  const capturedUid = uid || null;
  let token: string | null = null;
  let tokenFingerprint: string | null = null;

  try {
    token = await getFcmRegistrationToken();
    if (token) tokenFingerprint = await fingerprintToken(token);
  } catch {
    const owner = readPushTokenOwner();
    if (owner && (!capturedUid || owner.uid === capturedUid)) {
      tokenFingerprint = owner.tokenFingerprint;
    }
  }

  if (capturedUid) {
    rememberPendingPushDetach({
      uid: capturedUid,
      tokenFingerprint,
      token,
      at: Date.now(),
    });
  }

  resetMessagingClient();

  if (capturedUid && token && operationalMutationsAllowed()) {
    try {
      await removeNotificationDeviceByToken(capturedUid, token);
      clearPendingPushDetach();
    } catch {
      // Pending detach remains for flushPendingPushDetach.
    }
  }

  try {
    await revokeFcmRegistrationToken();
  } catch {
    // Best-effort; sign-out must still proceed.
  }

  resetMessagingClient();
  clearPushTokenOwner();
}

/**
 * Before associating a token with a new account, revoke any prior owner recorded
 * for this browser and rotate the FCM token so the old account cannot keep receiving.
 */
export async function prepareSharedDeviceTokenForAccount(nextUid: string): Promise<string | null> {
  const previous = readPushTokenOwner();
  if (previous && previous.uid !== nextUid) {
    await detachCurrentDeviceFromAccount(previous.uid);
  } else {
    await revokeFcmRegistrationToken();
    resetMessagingClient();
  }

  if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
    return null;
  }

  const token = await getFcmRegistrationToken();
  if (!token) return null;
  const tokenFingerprint = await fingerprintToken(token);
  rememberPushTokenOwner(nextUid, tokenFingerprint);
  clearPendingPushDetach();
  return token;
}
