import { fingerprintToken } from '../notifications/devices';
import {
  getFcmRegistrationToken,
  resetMessagingClient,
  revokeFcmRegistrationToken,
} from './messaging';
import { removeNotificationDeviceByToken } from './notification-devices';
import { invalidatePushDeliveryAuth } from './push-delivery-auth';
import {
  clearExcludedPushToken,
  clearPendingPushDetach,
  clearPushTokenOwner,
  nextOwnerMutationGeneration,
  ownerMutationStillCurrent,
  preserveExclusionFromPending,
  readExcludedPushToken,
  readPendingPushDetach,
  readPushTokenOwner,
  rememberPendingPushDetach,
  rememberPushTokenOwner,
  type PendingPushDetach,
} from './push-token-local';
import { operationalMutationsAllowed } from './write-env';

export {
  rememberPushTokenOwner,
  clearPushTokenOwner,
  readPushTokenOwner,
  nextOwnerMutationGeneration,
  ownerMutationStillCurrent,
  currentOwnerMutationGeneration,
} from './push-token-local';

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
  // Fingerprint exclusion must survive cleanup that clears the pending record.
  preserveExclusionFromPending(entry);
  return entry;
}

/**
 * Completes a detach that failed while offline or mid-sign-out.
 * Never revokes the current browser token when a different account now owns it.
 * Cleanup completion is separate from prior-token exclusion: successful revoke
 * may clear the pending record, but fingerprint exclusions remain until a
 * distinct replacement token is enrolled.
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
        preserveExclusionFromPending(pending);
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
    // Revoke reported success — keep fingerprint exclusion even if pending is cleared.
    preserveExclusionFromPending(pending);
  }

  if (!operationalMutationsAllowed()) return;

  try {
    if (pending.token) {
      await removeNotificationDeviceByToken(pending.uid, pending.token);
    }
    preserveExclusionFromPending(pending);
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
  // Invalidate recipient-bound display immediately — before any network work.
  void invalidatePushDeliveryAuth();
  resetMessagingClient();
  clearPushTokenOwner();

  const cleanup = (async () => {
    let token: string | null = pending?.token ?? null;
    try {
      token = await getFcmRegistrationToken();
      if (token && pending) {
        const tokenFingerprint = await fingerprintToken(token);
        if (!ownerMutationStillCurrent(mutationGen)) return;
        const nextPending = {
          ...pending,
          token,
          tokenFingerprint,
          at: Date.now(),
        };
        rememberPendingPushDetach(nextPending);
        preserveExclusionFromPending(nextPending);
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
    // Cleanup may finish after revoke, but fingerprint exclusion stays until
    // prepare confirms a distinct replacement token.
    if (revoked) {
      preserveExclusionFromPending(readPendingPushDetach());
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
 * Write the local owner marker only when `expectedGeneration` is still current.
 * Used by device upserts after awaits so a superseded enrollment cannot stick.
 */
export function rememberPushTokenOwnerIfCurrent(
  uid: string,
  tokenFingerprint: string,
  expectedGeneration: number,
): boolean {
  if (!ownerMutationStillCurrent(expectedGeneration)) return false;
  rememberPushTokenOwner(uid, tokenFingerprint);
  return true;
}

/**
 * Before associating a token with a new account, detach any prior owner recorded
 * for this browser and rotate the FCM token. Fail closed: never associate an
 * unresolved previous account's token with a new account. Nested detach bumps
 * generation; this function captures its enrollment generation only after that
 * nested work so it does not invalidate itself.
 */
export async function prepareSharedDeviceTokenForAccount(nextUid: string): Promise<string | null> {
  const previous = readPushTokenOwner();
  const pending = readPendingPushDetach();
  const excluded = readExcludedPushToken();
  const priorFingerprint =
    (previous && previous.uid !== nextUid ? previous.tokenFingerprint : null) ||
    (pending && pending.uid !== nextUid ? pending.tokenFingerprint : null) ||
    excluded?.tokenFingerprint ||
    null;
  const priorToken =
    (pending && pending.uid !== nextUid ? pending.token : null) || excluded?.token || null;

  if (previous && previous.uid !== nextUid) {
    await detachCurrentDeviceFromAccount(previous.uid);
  } else if (pending && pending.uid !== nextUid) {
    // Retry old account Firestore cleanup without claiming the browser token yet.
    if (pending.token && operationalMutationsAllowed()) {
      try {
        await removeNotificationDeviceByToken(pending.uid, pending.token);
      } catch {
        // Keep pending for the old uid — common when the new account is signed in.
      }
    }
  }

  const pendingAfter = readPendingPushDetach();
  const previousAfter = readPushTokenOwner();
  const excludedAfter = readExcludedPushToken();
  const unresolvedOther =
    Boolean(pendingAfter && pendingAfter.uid !== nextUid) ||
    Boolean(previousAfter && previousAfter.uid !== nextUid) ||
    Boolean(excludedAfter && excludedAfter.uid !== nextUid);

  if (unresolvedOther) {
    // Fail closed: require a successful revoke so the prior token cannot keep receiving.
    const revoked = await revokeFcmRegistrationToken().catch(() => false);
    resetMessagingClient();
    if (!revoked) {
      return null;
    }
    // Keep pending/exclusion until a distinct replacement is confirmed.
    if (pendingAfter) preserveExclusionFromPending(pendingAfter);
    if (previousAfter && previousAfter.uid !== nextUid) {
      clearPushTokenOwner();
    }
  } else {
    // Clean slate or same-account re-enrollment: rotate when possible.
    await revokeFcmRegistrationToken().catch(() => false);
    resetMessagingClient();
  }

  // Capture generation only after nested detach/revoke so we do not invalidate ourselves.
  const mutationGen = nextOwnerMutationGeneration();

  if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
    return null;
  }

  const token = await getFcmRegistrationToken();
  if (!token) return null;
  if (!ownerMutationStillCurrent(mutationGen)) return null;

  // Verified distinct token: refuse if FCM handed back the unresolved prior token.
  // Exclusion remains so a later enrollment attempt still fails closed.
  if (priorToken && token === priorToken) return null;

  const tokenFingerprint = await fingerprintToken(token);
  if (!ownerMutationStillCurrent(mutationGen)) return null;
  if (priorFingerprint && tokenFingerprint === priorFingerprint) return null;

  // Also refuse against any still-stored exclusion (covers fingerprint-only pending).
  const stillExcluded = readExcludedPushToken();
  if (stillExcluded?.tokenFingerprint && stillExcluded.tokenFingerprint === tokenFingerprint) {
    return null;
  }
  if (stillExcluded?.token && stillExcluded.token === token) {
    return null;
  }

  if (!rememberPushTokenOwnerIfCurrent(nextUid, tokenFingerprint, mutationGen)) {
    return null;
  }

  // Distinct replacement confirmed — clear cleanup and exclusion.
  clearPendingPushDetach();
  clearExcludedPushToken();
  return token;
}
