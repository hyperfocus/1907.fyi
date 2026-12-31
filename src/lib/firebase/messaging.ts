import {
  deleteToken,
  getMessaging,
  getToken,
  isSupported,
  onMessage,
  type Messaging,
} from 'firebase/messaging';
import { getFirebaseApp } from './client';
import { getFirebasePublicConfig } from './config';

const WORKER_WAIT_MS = 5000;

let messaging: Messaging | undefined;

export function getVapidKey(): string | null {
  const key = (import.meta.env.PUBLIC_FIREBASE_VAPID_KEY ?? '').trim();
  return key || null;
}

export async function isWebPushSupported(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (!getFirebasePublicConfig()) return false;
  if (!getVapidKey()) return false;
  try {
    return await isSupported();
  } catch {
    return false;
  }
}

export async function getFirebaseMessaging(): Promise<Messaging | null> {
  const app = getFirebaseApp();
  if (!app) return null;
  if (!(await isWebPushSupported())) return null;
  if (!messaging) {
    messaging = getMessaging(app);
  }
  return messaging;
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') return 'denied';
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  return Notification.requestPermission();
}

/** The worker registers on page load, so a first visit can get here before it exists. */
async function workerWhenReady(): Promise<ServiceWorkerRegistration | null> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), WORKER_WAIT_MS)),
  ]);
}

export async function getFcmRegistrationToken(): Promise<string | null> {
  const instance = await getFirebaseMessaging();
  const vapidKey = getVapidKey();
  if (!instance || !vapidKey) return null;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return null;

  const registration = (await navigator.serviceWorker.getRegistration()) ?? (await workerWhenReady());
  if (!registration) return null;

  return getToken(instance, {
    vapidKey,
    serviceWorkerRegistration: registration,
  });
}

/**
 * Deletes the current FCM registration token so the previous account cannot keep
 * receiving on this browser after logout or account switch. Best-effort.
 */
export async function revokeFcmRegistrationToken(): Promise<boolean> {
  try {
    const instance = await getFirebaseMessaging();
    if (!instance) return false;
    return await deleteToken(instance);
  } catch {
    return false;
  }
}

export async function subscribeForegroundMessages(
  handler: (payload: {
    title: string;
    body: string;
    href: string | null;
    deliveryAuth: string | null;
  }) => void,
): Promise<() => void> {
  const instance = await getFirebaseMessaging();
  if (!instance) return () => undefined;

  return onMessage(instance, (payload) => {
    const title = payload.notification?.title || payload.data?.title || '1907.fyi';
    const body = payload.notification?.body || payload.data?.body || '';
    const href =
      typeof payload.data?.href === 'string' && payload.data.href.startsWith('/')
        ? payload.data.href
        : null;
    const deliveryAuth =
      typeof payload.data?.deliveryAuth === 'string' ? payload.data.deliveryAuth : null;
    handler({ title, body, href, deliveryAuth });
  });
}

/** Clears the in-memory messaging handle after logout / account switch. */
export function resetMessagingClient(): void {
  messaging = undefined;
}
