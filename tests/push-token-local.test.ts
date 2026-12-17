import { afterEach, describe, expect, it } from 'vitest';
import {
  clearPendingPushDetach,
  clearPushTokenOwner,
  readPendingPushDetach,
  readPushTokenOwner,
  rememberPendingPushDetach,
  rememberPushTokenOwner,
} from '../src/lib/firebase/push-token-local';

afterEach(() => {
  clearPendingPushDetach();
  clearPushTokenOwner();
});

describe('push token local markers', () => {
  it('remembers and clears token ownership for shared-device isolation', () => {
    expect(readPushTokenOwner()).toBeNull();
    rememberPushTokenOwner('uid-a', 'abc'.repeat(20) + 'abcd');
    expect(readPushTokenOwner()).toEqual({
      uid: 'uid-a',
      tokenFingerprint: 'abc'.repeat(20) + 'abcd',
    });
    clearPushTokenOwner();
    expect(readPushTokenOwner()).toBeNull();
  });

  it('stores pending detach for offline logout retry', () => {
    rememberPendingPushDetach({
      uid: 'uid-b',
      tokenFingerprint: 'fp',
      token: 'token-value',
      at: 1,
    });
    expect(readPendingPushDetach()?.uid).toBe('uid-b');
    expect(readPendingPushDetach()?.token).toBe('token-value');
    clearPendingPushDetach();
    expect(readPendingPushDetach()).toBeNull();
  });
});
