/**
 * One description of this browser's push state. The settings page reads the facts once and draws every status
 * line, button and device row from them, so two parts of the page cannot disagree.
 */
import { detectPlatform } from './devices';

export type DeviceRegistration =
  /** Saved for this account and turned on. */
  | 'active'
  /** Saved for this account and turned off. */
  | 'off'
  /** Confirmed: no saved registration matches this browser. */
  | 'missing'
  /** The browser or the network could not answer, so nothing is claimed. */
  | 'unknown';

export type PushFacts = {
  supported: boolean;
  iosHomeScreenRequired: boolean;
  permission: 'granted' | 'denied' | 'default';
  registration: DeviceRegistration;
  /** Saved account preferences, not unsaved form edits. */
  masterEnabled: boolean;
  pushOptIn: boolean;
};

export type PushTone = 'ready' | 'action' | 'unknown';

export type PushState = {
  tone: PushTone;
  headline: string;
  account: string;
  permission: string;
  device: string;
  eligibility: string;
  /** Null when the action is available. Otherwise the reason it is disabled. */
  enableBlocked: string | null;
  testBlocked: string | null;
};

const BLOCKED =
  'Notifications for 1907.fyi are blocked in this browser. Allow them in the browser’s site settings, then reload this page.';
const UNSUPPORTED = 'This browser does not support web push notifications.';
const IOS = 'On iPhone or iPad, add 1907.fyi to your Home Screen and open it from there first.';

export function describePushState(facts: PushFacts): PushState {
  const { registration } = facts;
  const accountReady = facts.masterEnabled && facts.pushOptIn;
  const account = !facts.masterEnabled
    ? 'Notifications are turned off for this account.'
    : facts.pushOptIn
      ? 'This account allows browser push. Each device still has to be registered.'
      : 'This account does not allow browser push yet.';

  const stop = (reason: string, permission: string): PushState => ({
    tone: 'action',
    headline: 'This device cannot receive push notifications yet.',
    account,
    permission,
    device: 'Not registered.',
    eligibility: `Not eligible. ${reason}`,
    enableBlocked: reason,
    testBlocked: reason,
  });
  if (facts.iosHomeScreenRequired) return stop(IOS, 'Not available until 1907.fyi is on the Home Screen.');
  if (!facts.supported) return stop(UNSUPPORTED, 'Not available in this browser.');
  if (facts.permission === 'denied') return stop(BLOCKED, 'Blocked.');

  const permission = facts.permission === 'granted' ? 'Allowed.' : 'Not asked yet. Enable push on this device to choose.';

  if (registration === 'unknown') {
    const reason = 'This device’s registration could not be checked. Check the connection, then reload this page.';
    return {
      tone: 'unknown',
      headline: 'This device’s registration could not be checked.',
      account,
      permission,
      device: 'Could not be checked.',
      eligibility: 'Unknown. Reload this page to check again.',
      enableBlocked: null,
      testBlocked: reason,
    };
  }

  if (registration === 'missing' || facts.permission !== 'granted') {
    const reason = 'Enable push on this device first.';
    return {
      tone: 'action',
      headline: 'This device is not registered for push notifications.',
      account,
      permission,
      device: 'Not registered.',
      eligibility: `Not eligible. ${reason}`,
      enableBlocked: null,
      testBlocked: reason,
    };
  }

  if (registration === 'off') {
    const reason = 'Turn this device on first.';
    return {
      tone: 'action',
      headline: 'This device is registered but turned off.',
      account,
      permission,
      device: 'Registered, but turned off.',
      eligibility: `Not eligible. ${reason}`,
      enableBlocked: null,
      testBlocked: reason,
    };
  }

  if (!accountReady) {
    const reason = !facts.masterEnabled
      ? 'Turn on Enable notifications above and save preferences.'
      : 'Turn on Allow browser push for this account above and save preferences.';
    return {
      tone: 'action',
      headline: 'This device is registered, but account settings are stopping push notifications.',
      account,
      permission,
      device: 'Registered and turned on.',
      eligibility: `Not eligible. ${reason}`,
      enableBlocked: facts.masterEnabled ? null : reason,
      testBlocked: reason,
    };
  }

  return {
    tone: 'ready',
    headline: 'This device is registered and eligible for push notifications.',
    account,
    permission,
    device: 'Registered and turned on.',
    eligibility: 'Eligible.',
    enableBlocked: 'This device is already registered.',
    testBlocked: null,
  };
}

const PLATFORM_NAMES: Record<string, string> = {
  android: 'Android',
  ios: 'iPhone or iPad',
  macos: 'Mac',
  windows: 'Windows',
  linux: 'Linux',
};

function browserName(userAgent: string): string {
  if (/\bEdg(A|iOS)?\//.test(userAgent)) return 'Edge';
  if (/\bOPR\//.test(userAgent)) return 'Opera';
  if (/SamsungBrowser\//.test(userAgent)) return 'Samsung Internet';
  if (/\b(Firefox|FxiOS)\//.test(userAgent)) return 'Firefox';
  if (/\b(Chrome|CriOS)\//.test(userAgent)) return 'Chrome';
  if (/\bSafari\//.test(userAgent)) return 'Safari';
  return 'Browser';
}

/** For example “Chrome on Android”. */
export function describeUserAgent(userAgent: string, platform = detectPlatform(userAgent)): string {
  const where = PLATFORM_NAMES[platform];
  return where ? `${browserName(userAgent)} on ${where}` : browserName(userAgent);
}

/**
 * Every registration used to be saved with the label “This browser”, which is only true on one device. That label
 * is ignored here; the caller marks the current device from its id.
 */
export function deviceDisplayName(device: { label: string; userAgent: string; platform: string }): string {
  const label = device.label.trim();
  return label && label !== 'This browser' ? label : describeUserAgent(device.userAgent, device.platform);
}

/** The result shown after a test. FCM acceptance is never described as delivery. */
export function describeTestPush(
  result: { accepted: boolean; message: string },
  at: string,
): { status: string; toast: string; tone: 'info' | 'error' } {
  if (result.accepted) {
    return {
      status: `Sent to the push service at ${at}. This does not confirm that it reached this device. Look for “1907.fyi test notification” in this device’s notifications. If it is not there within a minute, check that the browser is allowed to show notifications in the device’s own settings.`,
      toast: 'Test sent to the push service. Check this device’s notifications.',
      tone: 'info',
    };
  }
  return { status: `Not sent (${at}). ${result.message}`, toast: `Test not sent. ${result.message}`, tone: 'error' };
}
