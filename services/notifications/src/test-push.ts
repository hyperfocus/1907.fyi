import type { NotificationsConfig } from './config.js';
import type { NotificationDb } from './db.js';
import { deliveryDocumentId, sanitizeNotificationHref } from './shared/types.js';
import { isInsideQuietHours } from './shared/quiet-hours.js';
import { errorCode, isInvalidTokenError, type FcmAdapter } from './fcm.js';
import { readOpsControl } from './firestore.js';
import { loadPrefs } from './work.js';
import { toDate } from './time.js';

export const TEST_PUSH_MIN_INTERVAL_MS = 60_000;
export const TEST_PUSH_DAILY_LIMIT = 10;
const DEVICE_ID = /^[0-9a-f]{40}$/;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RECENT_REQUEST_LIMIT = 20;

export type TestPushResult = {
  status: number;
  body: Record<string, unknown>;
};

export type IdTokenVerifier = (token: string) => Promise<{ uid: string }>;

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function dayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function productionOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && (url.hostname === '1907.fyi' || url.hostname === 'www.1907.fyi');
  } catch {
    return false;
  }
}

export async function verifyFirebaseIdToken(token: string): Promise<{ uid: string }> {
  const { getAuth } = await import('firebase-admin/auth');
  const decoded = await getAuth().verifyIdToken(token);
  if (!decoded.uid) throw new Error('missing uid');
  return { uid: decoded.uid };
}

export async function sendCurrentDeviceTest(input: {
  db: NotificationDb;
  fcm: FcmAdapter;
  config: NotificationsConfig;
  authorization: string | undefined;
  origin: string | undefined;
  deviceId: unknown;
  requestId: unknown;
  now?: Date;
  verifyIdToken?: IdTokenVerifier;
}): Promise<TestPushResult> {
  if (!productionOriginAllowed(input.origin)) {
    return { status: 403, body: { ok: false, accepted: false, error: 'preview_blocked', message: 'Test notifications are available on the production site only.' } };
  }

  const header = input.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    return { status: 401, body: { ok: false, accepted: false, error: 'unauthenticated', message: 'Sign in to send a test notification.' } };
  }

  let uid: string;
  try {
    uid = (await (input.verifyIdToken ?? verifyFirebaseIdToken)(token)).uid;
  } catch {
    return { status: 401, body: { ok: false, accepted: false, error: 'unauthenticated', message: 'Sign in again, then send the test notification.' } };
  }

  if (typeof input.deviceId !== 'string' || !DEVICE_ID.test(input.deviceId)) {
    return {
      status: 400,
      body: {
        ok: false,
        accepted: false,
        error: 'device_required',
        message: 'This browser is not registered for push. Enable push on this device, then try again.',
      },
    };
  }

  if (typeof input.requestId !== 'string' || !REQUEST_ID.test(input.requestId)) {
    return {
      status: 400,
      body: {
        ok: false,
        accepted: false,
        error: 'request_id_required',
        message: 'Send the test again from this page so the request can be checked once.',
      },
    };
  }
  const requestId = input.requestId;

  const now = input.now ?? new Date();
  const control = await readOpsControl(input.db, input.config);
  if (control.killSwitch) {
    return { status: 503, body: { ok: false, accepted: false, error: 'kill_switch', message: 'Notification delivery is paused. Try again after delivery is resumed.' } };
  }
  if (control.dryRun) {
    return { status: 503, body: { ok: false, accepted: false, error: 'dry_run', message: 'Notification delivery is still in dry run, so a real push cannot be sent yet.' } };
  }

  const prefs = await loadPrefs(input.db, uid);
  if (!prefs.masterEnabled) {
    return { status: 409, body: { ok: false, accepted: false, error: 'master_off', message: 'Turn on Enable notifications, save preferences, then send the test.' } };
  }
  if (!prefs.pushOptIn) {
    return { status: 409, body: { ok: false, accepted: false, error: 'push_opt_out', message: 'Allow browser push for this account, then send the test.' } };
  }
  if (isInsideQuietHours(prefs.quietHours, now, prefs.timezone)) {
    return { status: 409, body: { ok: false, accepted: false, error: 'quiet_hours', message: 'Quiet hours are active. Send the test after quiet hours end.' } };
  }

  const devicePath = `users/${uid}/notificationDevices/${input.deviceId}`;
  const device = await input.db.get(devicePath);
  const fcmToken = str(device?.data.token);
  const deliveryAuth = str(device?.data.deliveryAuth);
  if (!device || device.data.enabled !== true || !fcmToken || !deliveryAuth) {
    return {
      status: 409,
      body: {
        ok: false,
        accepted: false,
        error: 'device_ineligible',
        message: 'This device is not registered or is turned off. Enable push on this device, then try again.',
      },
    };
  }

  const limitPath = `notificationTestLimits/${uid}`;
  const limited = await input.db.runTransaction(async (tx) => {
    const existing = await tx.get(limitPath);
    const recent = Array.isArray(existing?.data.recentRequestIds)
      ? existing.data.recentRequestIds.filter((value): value is string => typeof value === 'string')
      : [];
    if (recent.includes(requestId)) return 'replay';
    const lastSent = toDate(existing?.data.lastSentAt);
    if (lastSent && now.getTime() - lastSent.getTime() < TEST_PUSH_MIN_INTERVAL_MS) {
      return 'rate';
    }
    const today = dayKey(now);
    const count = existing?.data.dayKey === today && typeof existing.data.dayCount === 'number' ? existing.data.dayCount : 0;
    if (count >= TEST_PUSH_DAILY_LIMIT) return 'daily';
    tx.set(limitPath, {
      lastSentAt: now,
      dayKey: today,
      dayCount: count + 1,
      recentRequestIds: [...recent, requestId].slice(-RECENT_REQUEST_LIMIT),
      updatedAt: now,
    });
    return null;
  });
  if (limited === 'replay') {
    return { status: 409, body: { ok: false, accepted: false, error: 'replayed', message: 'This test request was already used. Send a new test from this page.' } };
  }
  if (limited === 'rate') {
    return { status: 429, body: { ok: false, accepted: false, error: 'rate_limited', message: 'Wait a minute before sending another test notification.' } };
  }
  if (limited === 'daily') {
    return { status: 429, body: { ok: false, accepted: false, error: 'daily_limit', message: 'This account has reached today’s test-notification limit.' } };
  }

  const deliveryKey = `test_${uid}_${input.deviceId}_${now.getTime()}`;
  const href = sanitizeNotificationHref('/account/notifications/');
  const title = '1907.fyi test notification';
  const body = 'This is a test of browser push on this device.';
  const inboxId = deliveryDocumentId(deliveryKey, 'inbox');
  await input.db.set(`users/${uid}/notifications/${inboxId}`, {
    type: 'device_test',
    category: 'deviceTest',
    title,
    body,
    href,
    sourceType: null,
    sourceId: null,
    occurrenceId: null,
    createdAt: now,
    readAt: null,
    dismissedAt: null,
    deliveryKey,
  });
  await input.db.set(`notificationDeliveries/${inboxId}`, {
    uid,
    workId: null,
    deliveryKey,
    channel: 'inbox',
    status: 'sent',
    attemptCount: 1,
    lastError: null,
    deviceId: null,
    createdAt: now,
    completedAt: now,
  });

  try {
    await input.fcm.send({ token: fcmToken, title, body, href, deliveryAuth });
    const pushId = deliveryDocumentId(deliveryKey, 'push', input.deviceId);
    await input.db.set(`notificationDeliveries/${pushId}`, {
      uid,
      workId: null,
      deliveryKey,
      channel: 'push',
      status: 'sent',
      attemptCount: 1,
      lastError: null,
      deviceId: input.deviceId,
      createdAt: now,
      completedAt: now,
    });
    return {
      status: 200,
      body: {
        ok: true,
        accepted: true,
        inboxWritten: true,
        message: 'The delivery request was accepted. Check this device and the notification center. Acceptance is not confirmation that the device displayed the notification.',
      },
    };
  } catch (error) {
    const code = errorCode(error);
    if (isInvalidTokenError(error)) {
      await input.db.delete(devicePath);
      return {
        status: 409,
        body: {
          ok: false,
          accepted: false,
          inboxWritten: true,
          error: 'registration_expired',
          message: 'This device registration is no longer valid. Enable push on this device again, then send another test.',
        },
      };
    }
    const pushId = deliveryDocumentId(deliveryKey, 'push', input.deviceId);
    await input.db.set(`notificationDeliveries/${pushId}`, {
      uid,
      workId: null,
      deliveryKey,
      channel: 'push',
      status: 'failed',
      attemptCount: 1,
      lastError: code,
      deviceId: input.deviceId,
      createdAt: now,
      completedAt: now,
    });
    return {
      status: 502,
      body: {
        ok: false,
        accepted: false,
        inboxWritten: true,
        error: 'delivery_failed',
        message: 'The inbox test was saved, but the push delivery request failed. Confirm this device is registered and try again.',
      },
    };
  }
}
