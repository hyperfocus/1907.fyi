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

vi.mock('../src/lib/notifications/devices', () => ({
  fingerprintToken: vi.fn(async () => 'fp'.repeat(32)),
}));

import {
  beginDetachCurrentDeviceFromAccount,
  flushPendingPushDetach,
  prepareSharedDeviceTokenForAccount,
} from '../src/lib/firebase/notification-session';
import {
  clearPendingPushDetach,
  clearPushTokenOwner,
  readPendingPushDetach,
  readPushTokenOwner,
  rememberPushTokenOwner,
} from '../src/lib/firebase/push-token-local';
import { getFcmRegistrationToken, revokeFcmRegistrationToken } from '../src/lib/firebase/messaging';
import { removeNotificationDeviceByToken } from '../src/lib/firebase/notification-devices';

afterEach(() => {
  clearPendingPushDetach();
  clearPushTokenOwner();
  vi.clearAllMocks();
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
    // Pending must remain when revoke failed.
    expect(readPendingPushDetach()?.uid).toBe('uid-old');
  });

  it('does not revoke a newer owner token while flushing old pending cleanup', async () => {
    rememberPushTokenOwner('uid-new', 'fp'.repeat(32));
    // Simulate leftover pending for previous account.
    const { rememberPendingPushDetach } = await import('../src/lib/firebase/push-token-local');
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
});
