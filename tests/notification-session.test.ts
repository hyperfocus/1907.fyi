import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/firebase/messaging', () => ({
  getFcmRegistrationToken: vi.fn(async () => 'token-a'),
  resetMessagingClient: vi.fn(),
  revokeFcmRegistrationToken: vi.fn(async () => true),
}));

vi.mock('../src/lib/firebase/notification-devices', () => ({
  removeNotificationDeviceByToken: vi.fn(async () => undefined),
}));

vi.mock('../src/lib/firebase/write-env', () => ({
  operationalMutationsAllowed: () => true,
}));

vi.mock('../src/lib/firebase/push-delivery-auth', () => ({
  invalidatePushDeliveryAuth: vi.fn(async () => undefined),
}));

vi.mock('../src/lib/notifications/devices', () => ({
  fingerprintToken: vi.fn(async (token: string) => `fp-${token}`.padEnd(64, '0')),
}));

import {
  beginDetachCurrentDeviceFromAccount,
  flushPendingPushDetach,
  prepareSharedDeviceTokenForAccount,
  rememberPushTokenOwnerIfCurrent,
} from '../src/lib/firebase/notification-session';
import {
  clearExcludedPushToken,
  clearPendingPushDetach,
  clearPushTokenOwner,
  currentOwnerMutationGeneration,
  nextOwnerMutationGeneration,
  readExcludedPushToken,
  readPendingPushDetach,
  readPushTokenOwner,
  rememberPendingPushDetach,
  rememberPushTokenOwner,
  resetOwnerMutationGenerationForTests,
} from '../src/lib/firebase/push-token-local';
import { getFcmRegistrationToken, revokeFcmRegistrationToken } from '../src/lib/firebase/messaging';
import { removeNotificationDeviceByToken } from '../src/lib/firebase/notification-devices';

afterEach(() => {
  clearPendingPushDetach();
  clearExcludedPushToken();
  clearPushTokenOwner();
  resetOwnerMutationGenerationForTests();
  vi.clearAllMocks();
  vi.mocked(getFcmRegistrationToken).mockResolvedValue('token-a');
  vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
  vi.mocked(removeNotificationDeviceByToken).mockResolvedValue(undefined);
});

describe('notification session isolation', () => {
  it('persists pending detach synchronously before async cleanup', async () => {
    rememberPushTokenOwner('uid-old', 'fp'.repeat(32));
    const { pending, cleanup } = beginDetachCurrentDeviceFromAccount('uid-old');
    expect(pending?.uid).toBe('uid-old');
    expect(readPendingPushDetach()?.uid).toBe('uid-old');
    expect(readPushTokenOwner()).toBeNull();
    await cleanup;
  });

  it('does not clear pending cleanup when revoke returns false', async () => {
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValueOnce(false);
    rememberPushTokenOwner('uid-old', 'fp'.repeat(32));
    await beginDetachCurrentDeviceFromAccount('uid-old').cleanup;
    expect(readPendingPushDetach()?.uid).toBe('uid-old');
  });

  it('does not revoke a newer owner token while flushing old pending cleanup', async () => {
    rememberPushTokenOwner('uid-new', 'fp'.repeat(32));
    rememberPendingPushDetach({
      uid: 'uid-old',
      token: 'old-token',
      tokenFingerprint: 'old-fp',
      at: Date.now(),
    });
    await flushPendingPushDetach();
    expect(revokeFcmRegistrationToken).not.toHaveBeenCalled();
    expect(removeNotificationDeviceByToken).toHaveBeenCalledWith('uid-old', 'old-token');
  });

  it('guards owner-marker writes against stale prepare operations', async () => {
    let calls = 0;
    vi.mocked(getFcmRegistrationToken).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        // Concurrent detach advances the mutation generation before prepare finishes.
        beginDetachCurrentDeviceFromAccount('uid-other');
      }
      return 'token-new';
    });
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
    const token = await prepareSharedDeviceTokenForAccount('uid-a');
    expect(token).toBeNull();
    expect(readPushTokenOwner()?.uid).not.toBe('uid-a');
  });

  it('fails closed when pending detach revoke fails and getToken would reuse account A token for B', async () => {
    // Independent reproduction: A left a pending detach; revoke fails; Firestore delete
    // fails because B is authenticated; getToken still returns A's token.
    rememberPendingPushDetach({
      uid: 'uid-a',
      token: 'token-a',
      tokenFingerprint: 'fp-token-a'.padEnd(64, '0'),
      at: Date.now(),
    });
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(false);
    vi.mocked(removeNotificationDeviceByToken).mockRejectedValue(new Error('permission-denied'));
    vi.mocked(getFcmRegistrationToken).mockResolvedValue('token-a');

    const token = await prepareSharedDeviceTokenForAccount('uid-b');

    expect(token).toBeNull();
    expect(readPushTokenOwner()?.uid).not.toBe('uid-b');
    expect(readPendingPushDetach()?.uid).toBe('uid-a');
    expect(getFcmRegistrationToken).not.toHaveBeenCalled();
  });

  it('requires a distinct rotated token after successful revoke of an unresolved prior account', async () => {
    rememberPendingPushDetach({
      uid: 'uid-a',
      token: 'token-a',
      tokenFingerprint: 'fp-token-a'.padEnd(64, '0'),
      at: Date.now(),
    });
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
    vi.mocked(removeNotificationDeviceByToken).mockRejectedValue(new Error('permission-denied'));
    // FCM incorrectly returns the same token string after a reported revoke.
    vi.mocked(getFcmRegistrationToken).mockResolvedValue('token-a');

    const token = await prepareSharedDeviceTokenForAccount('uid-b');

    expect(token).toBeNull();
    expect(readPushTokenOwner()?.uid).not.toBe('uid-b');
    // Prior exclusion must remain so a later attempt cannot accept the same token.
    expect(readPendingPushDetach()?.uid).toBe('uid-a');
    expect(readPendingPushDetach()?.token).toBe('token-a');
  });

  it('repeated enrollment still refuses the original token after revoke reported success', async () => {
    rememberPendingPushDetach({
      uid: 'uid-a',
      token: 'token-a',
      tokenFingerprint: 'fp-token-a'.padEnd(64, '0'),
      at: Date.now(),
    });
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
    vi.mocked(removeNotificationDeviceByToken).mockRejectedValue(new Error('permission-denied'));
    vi.mocked(getFcmRegistrationToken).mockResolvedValue('token-a');

    expect(await prepareSharedDeviceTokenForAccount('uid-b')).toBeNull();
    expect(await prepareSharedDeviceTokenForAccount('uid-b')).toBeNull();
    expect(readPushTokenOwner()?.uid).not.toBe('uid-b');
    expect(readPendingPushDetach()?.token).toBe('token-a');
  });

  it('enrolls B only after successful revoke yields a distinct token', async () => {
    rememberPendingPushDetach({
      uid: 'uid-a',
      token: 'token-a',
      tokenFingerprint: 'fp-token-a'.padEnd(64, '0'),
      at: Date.now(),
    });
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
    vi.mocked(removeNotificationDeviceByToken).mockRejectedValue(new Error('permission-denied'));
    vi.mocked(getFcmRegistrationToken).mockResolvedValue('token-b');

    const token = await prepareSharedDeviceTokenForAccount('uid-b');

    expect(token).toBe('token-b');
    expect(readPushTokenOwner()?.uid).toBe('uid-b');
    expect(readPendingPushDetach()).toBeNull();
  });

  it('nested detach during prepare does not invalidate a legitimate enrollment', async () => {
    rememberPushTokenOwner('uid-a', 'fp-token-a'.padEnd(64, '0'));
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
    // Detach cleanup may still observe A's token; enrollment must receive a distinct one.
    let calls = 0;
    vi.mocked(getFcmRegistrationToken).mockImplementation(async () => {
      calls += 1;
      return calls === 1 ? 'token-a' : 'token-b';
    });

    const token = await prepareSharedDeviceTokenForAccount('uid-b');

    expect(token).toBe('token-b');
    expect(readPushTokenOwner()?.uid).toBe('uid-b');
    expect(readExcludedPushToken()).toBeNull();
  });

  it('rememberPushTokenOwnerIfCurrent rejects stale generations', () => {
    const gen = nextOwnerMutationGeneration();
    nextOwnerMutationGeneration();
    expect(rememberPushTokenOwnerIfCurrent('uid-x', 'fp'.repeat(32), gen)).toBe(false);
    expect(readPushTokenOwner()).toBeNull();

    const current = currentOwnerMutationGeneration();
    expect(rememberPushTokenOwnerIfCurrent('uid-y', 'fp'.repeat(32), current)).toBe(true);
    expect(readPushTokenOwner()?.uid).toBe('uid-y');
  });

  it('fingerprint-only pending: flush after revoke keeps exclusion so B cannot re-enroll the same token', async () => {
    // Pending A captured fingerprint only (token still null — logout before getToken).
    rememberPendingPushDetach({
      uid: 'uid-a',
      token: null,
      tokenFingerprint: 'fp-token-a'.padEnd(64, '0'),
      at: Date.now(),
    });
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
    vi.mocked(getFcmRegistrationToken).mockResolvedValue('token-a');

    await flushPendingPushDetach();

    // Cleanup may clear the pending record after successful revoke…
    expect(readPendingPushDetach()).toBeNull();
    // …but fingerprint exclusion must remain for enrollment retries / reloads.
    expect(readExcludedPushToken()?.tokenFingerprint).toBe('fp-token-a'.padEnd(64, '0'));

    expect(await prepareSharedDeviceTokenForAccount('uid-b')).toBeNull();
    expect(await prepareSharedDeviceTokenForAccount('uid-b')).toBeNull();
    expect(readPushTokenOwner()?.uid).not.toBe('uid-b');
    expect(readExcludedPushToken()?.tokenFingerprint).toBe('fp-token-a'.padEnd(64, '0'));
  });

  it('fingerprint-only exclusion clears only after a distinct replacement enrolls', async () => {
    rememberPendingPushDetach({
      uid: 'uid-a',
      token: null,
      tokenFingerprint: 'fp-token-a'.padEnd(64, '0'),
      at: Date.now(),
    });
    vi.mocked(revokeFcmRegistrationToken).mockResolvedValue(true);
    await flushPendingPushDetach();
    expect(readExcludedPushToken()?.tokenFingerprint).toBe('fp-token-a'.padEnd(64, '0'));

    vi.mocked(getFcmRegistrationToken).mockResolvedValue('token-b');
    const token = await prepareSharedDeviceTokenForAccount('uid-b');
    expect(token).toBe('token-b');
    expect(readExcludedPushToken()).toBeNull();
    expect(readPendingPushDetach()).toBeNull();
  });
});
