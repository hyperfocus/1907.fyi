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
  type PendingPushDetach,
} from './push-token-local';
import { operationalMutationsAllowed } from './write-env';

export { rememberPushTokenOwner, clearPushTokenOwner, readPushTokenOwner } from './push-token-local';

/** Monotonic guard so a stale prepare/detach cannot overwrite a newer owner's marker. */
let ownerMutationGeneration = 0;

function nextOwnerMutationGeneration(): number {
  ownerMutationGeneration += 1;
  return ownerMutationGeneration;
}

function ownerMutationStillCurrent(expected: number): boolean {
  return expected === ownerMutationGeneration;
}

/**
 * Persist cleanup identifiers synchronously before any network work so offline
 * logout still has a durable pending detach even if revoke/delete never run.
 */
function capturePendingDetachSync(uid: string | null): PendingPushDetach | null {
  if (!uid) return null;
  const owner = readPushTokenOwner();
  const entry: PendingPushDetach = {
    uid,
    tokenFingerprint: owner?.uid === uid ? owner.tokenFingerprint : null,
    token: null,
    at: Date.now(),
  };
  rememberPendingPushDetach(entry);
  return entry;
}

/**
 * Completes a detach that failed while offline or mid-sign-out.
 * Never revokes the current browser token when a different account now owns it.
 * Only clears pending cleanup after successful revoke (when a token was known)
 * or after successful Firestore delete when revoke is not required.
 */
export async function flushPendingPushDetach(): Promise<void> {
  const pending = readPendingPushDetach();
  if (!pending?.uid) return;

  const currentOwner = readPushTokenOwner();
  // Another account already owns this browser token — do not revoke their token.
  if (currentOwner && currentOwner.uid !== pending.uid) {
    // Still try to delete the old account's device doc if we have a stored token
    // and the signed-in user happens to be that old uid (re-login cleanup).
    if (pending.token && operationalMutationsAllowed()) {
      try {
        await removeNotificationDeviceByToken(pending.uid, pending.token);
        clearPendingPushDetach();
      } catch {
        // Keep pending.
      }
    }
    return;
  }

  if (pending.token || pending.tokenFingerprint) {
    const revoked = await revokeFcmRegistrationToken().catch(() => false);
    if (!revoked) {
      // Keep pending; do not clear owner markers or associate with another user.
      return;
    }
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
 * Capture pending detach synchronously, then best-effort cleanup without blocking
 * the caller. Sign-out must call this without awaiting the async network work.
 */
export function beginDetachCurrentDeviceFromAccount(uid: string | null | undefined): {
  pending: PendingPushDetach | null;
  cleanup: Promise<void>;
} {
  const capturedUid = uid || null;
  const mutationGen = nextOwnerMutationGeneration();
  const pending = capturePendingDetachSync(capturedUid);
  resetMessagingClient();
  clearPushTokenOwner();

  const cleanup = (async () => {
    let token: string | null = pending?.token ?? null;
    try {
      token = await getFcmRegistrationToken();
      if (token && pending) {
        const tokenFingerprint = await fingerprintToken(token);
        if (!ownerMutationStillCurrent(mutationGen)) return;
        rememberPendingPushDetach({
          ...pending,
          token,
          tokenFingerprint,
          at: Date.now(),
        });
      }
    } catch {
      // Use sync-captured pending state.
    }

    if (!ownerMutationStillCurrent(mutationGen)) return;

    if (capturedUid && token && operationalMutationsAllowed()) {
      try {
        await removeNotificationDeviceByToken(capturedUid, token);
      } catch {
        // Pending detach remains.
      }
    }

    if (!ownerMutationStillCurrent(mutationGen)) return;

    const revoked = await revokeFcmRegistrationToken().catch(() => false);
    if (!ownerMutationStillCurrent(mutationGen)) return;

    resetMessagingClient();
    // Only clear pending when revoke succeeded (token can no longer receive).
    if (revoked) {
      clearPendingPushDetach();
    }
  })();

  return { pending, cleanup };
}

/**
 * Full detach used when the caller can wait (account switch while still signed in).
 * Checks revoke boolean before clearing pending cleanup.
 */
export async function detachCurrentDeviceFromAccount(uid: string | null | undefined): Promise<void> {
  const { cleanup } = beginDetachCurrentDeviceFromAccount(uid);
  await cleanup;
}

/**
 * Before associating a token with a new account, detach any prior owner recorded
 * for this browser and rotate the FCM token. Does not clear a failed pending
 * detach for a different uid, and does not revoke a newer owner's token.
 */
export async function prepareSharedDeviceTokenForAccount(nextUid: string): Promise<string | null> {
  const mutationGen = nextOwnerMutationGeneration();
  const previous = readPushTokenOwner();
  const pending = readPendingPushDetach();

  if (previous && previous.uid !== nextUid) {
    await detachCurrentDeviceFromAccount(previous.uid);
  } else if (pending && pending.uid !== nextUid) {
    // Retry old account cleanup without revoking a token that may already belong
    // to the account we are about to enroll.
    if (pending.token && operationalMutationsAllowed()) {
      try {
        await removeNotificationDeviceByToken(pending.uid, pending.token);
        if (ownerMutationStillCurrent(mutationGen)) clearPendingPushDetach();
      } catch {
        // Keep pending for the old uid.
      }
    }
  } else {
    const revoked = await revokeFcmRegistrationToken();
    resetMessagingClient();
    if (!revoked && previous?.uid === nextUid) {
      // Re-enrollment for same account; continue to getToken which may refresh.
    }
  }

  if (!ownerMutationStillCurrent(mutationGen)) return null;

  if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
    return null;
  }

  const token = await getFcmRegistrationToken();
  if (!token) return null;
  if (!ownerMutationStillCurrent(mutationGen)) return null;

  const tokenFingerprint = await fingerprintToken(token);
  if (!ownerMutationStillCurrent(mutationGen)) return null;

  rememberPushTokenOwner(nextUid, tokenFingerprint);
  // Do not clear a pending detach for a different uid — that cleanup is still owed.
  const stillPending = readPendingPushDetach();
  if (!stillPending || stillPending.uid === nextUid) {
    clearPendingPushDetach();
  }
  return token;
}
