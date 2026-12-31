import { describe, expect, it } from 'vitest';
import {
  describePushState,
  describeTestPush,
  describeUserAgent,
  deviceDisplayName,
  type PushFacts,
} from '../src/lib/notifications/device-state';

const ANDROID =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

const ready: PushFacts = {
  supported: true,
  iosHomeScreenRequired: false,
  permission: 'granted',
  registration: 'active',
  masterEnabled: true,
  pushOptIn: true,
};

describe('push state for this browser', () => {
  it('is eligible only when registration, permission and account settings all allow it', () => {
    const state = describePushState(ready);
    expect(state.tone).toBe('ready');
    expect(state.headline).toContain('registered and eligible');
    expect(state.testBlocked).toBeNull();
    expect(state.enableBlocked).toContain('already registered');
  });

  const notReady: [string, Partial<PushFacts>][] = [
    ['unsupported browser', { supported: false }],
    ['iPhone outside the Home Screen', { iosHomeScreenRequired: true }],
    ['blocked permission', { permission: 'denied' }],
    ['permission not asked', { permission: 'default', registration: 'missing' }],
    ['not registered', { registration: 'missing' }],
    ['registered but off', { registration: 'off' }],
    ['lookup failed', { registration: 'unknown' }],
    ['master switch off', { masterEnabled: false }],
    ['account push off', { pushOptIn: false }],
  ];
  it.each(notReady)('explains why a test is unavailable: %s', (_name, change) => {
    const state = describePushState({ ...ready, ...change });
    expect(state.tone).not.toBe('ready');
    expect(state.testBlocked).toBeTruthy();
    expect(state.eligibility).not.toBe('Eligible.');
    expect(state.headline).not.toContain('eligible for');
  });

  it('does not treat an account preference as device registration', () => {
    const state = describePushState({ ...ready, registration: 'missing' });
    expect(state.account).toContain('allows browser push');
    expect(state.device).toBe('Not registered.');
    expect(state.enableBlocked).toBeNull();
  });

  it('does not report a failed lookup as unregistered', () => {
    const state = describePushState({ ...ready, registration: 'unknown' });
    expect(state.headline).not.toContain('not registered');
    expect(state.device).toBe('Could not be checked.');
    expect(state.enableBlocked).toBeNull();
  });

  it('agrees with itself when permission was removed after registration', () => {
    const state = describePushState({ ...ready, permission: 'denied', registration: 'active' });
    expect(state.device).toBe('Not registered.');
    expect(state.enableBlocked).toContain('blocked');
    expect(state.testBlocked).toBe(state.enableBlocked);
  });
});

describe('device names', () => {
  it('names each device by browser and platform', () => {
    expect(describeUserAgent(ANDROID)).toBe('Chrome on Android');
    expect(describeUserAgent(WINDOWS)).toBe('Chrome on Windows');
    expect(describeUserAgent(`${WINDOWS} Edg/143.0.0.0`)).toBe('Edge on Windows');
    expect(describeUserAgent('')).toBe('Browser');
  });

  it('ignores the old label that called every device “This browser”', () => {
    expect(deviceDisplayName({ label: 'This browser', userAgent: ANDROID, platform: 'android' })).toBe('Chrome on Android');
    expect(deviceDisplayName({ label: 'Hall tablet', userAgent: ANDROID, platform: 'android' })).toBe('Hall tablet');
  });
});

describe('test result wording', () => {
  it('never describes push-service acceptance as delivery', () => {
    const shown = describeTestPush({ accepted: true, message: 'ignored' }, '7:52 PM');
    expect(shown.status).toContain('does not confirm that it reached this device');
    expect(`${shown.status} ${shown.toast}`).not.toMatch(/\bdelivered\b|\bsuccess/i);
    expect(shown.tone).toBe('info');
  });

  it('says plainly when nothing was sent', () => {
    const shown = describeTestPush({ accepted: false, message: 'Quiet hours are active.' }, '7:52 PM');
    expect(shown.status).toBe('Not sent (7:52 PM). Quiet hours are active.');
    expect(shown.tone).toBe('error');
  });
});
