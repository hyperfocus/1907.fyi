/* STRATEGY: network-first for documents.
   Online visits always prefer a fresh response so governance pages do not stay stale.
   Previously opened pages remain available if the network fails.
   Hashed build assets are cache-first. The search index is revalidated.
   Authenticated shells (/account/, /admin/) and credentialed responses are never cached.
   Firebase Cloud Messaging reuses this worker — do not register a second service worker. */

const CACHE_VERSION = 'v5';
const PRECACHE = `1907-precache-${CACHE_VERSION}`;
const PAGES = `1907-pages-${CACHE_VERSION}`;
const ASSETS = `1907-assets-${CACHE_VERSION}`;
const CURRENT_CACHES = [PRECACHE, PAGES, ASSETS];
const NETWORK_TIMEOUT_MS = 4000;
const FIREBASE_SW_CONFIG_URL = '/firebase-sw-config.json';

const PRECACHE_URLS = [
  '/offline/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

/**
 * Import Firebase compat scripts synchronously during worker evaluation.
 * importScripts after install/activate is unreliable for cold-started workers.
 */
let firebaseScriptsLoaded = false;
try {
  if (typeof importScripts === 'function') {
    importScripts(
      'https://www.gstatic.com/firebasejs/12.16.0/firebase-app-compat.js',
      'https://www.gstatic.com/firebasejs/12.16.0/firebase-messaging-compat.js',
    );
    firebaseScriptsLoaded = Boolean(self.firebase);
  }
} catch {
  firebaseScriptsLoaded = false;
}

let messagingInitialized = false;
let messagingConfigPromise = null;
/** Prevents duplicate system notifications when both push and onBackgroundMessage fire. */
const handledPushIds = new Set();

const DELIVERY_AUTH_DB = '1907-fyi-push';
const DELIVERY_AUTH_STORE = 'delivery';
const DELIVERY_AUTH_KEY = 'auth';
/** undefined = not loaded; null = cleared/unauthorized; string = enrolled opaque auth. */
let deliveryAuthMemory = undefined;
/**
 * Test-only durable substitute. Production never falls back to a cache when
 * IndexedDB open/read fails — those paths return null (fail closed).
 */
let deliveryAuthTestStoreEnabled = false;
let deliveryAuthTestValue = null;
/** Test-only: force durable reads to fail closed (simulates IDB errors). */
let deliveryAuthForceReadFailure = false;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(PRECACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => !CURRENT_CACHES.includes(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
      .then(() => ensureFirebaseMessagingReady()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === '1907:FCM_CONFIG' && event.data.config) {
    initFirebaseMessaging(event.data.config);
  }
  if (event.data?.type === '1907:CLEAR_DELIVERY_AUTH') {
    deliveryAuthMemory = null;
    if (deliveryAuthTestStoreEnabled) deliveryAuthTestValue = null;
    event.waitUntil?.(clearDeliveryAuthIdb());
  }
  if (event.data?.type === '1907:SET_DELIVERY_AUTH' && typeof event.data.deliveryAuth === 'string') {
    deliveryAuthMemory = event.data.deliveryAuth;
    if (deliveryAuthTestStoreEnabled) deliveryAuthTestValue = event.data.deliveryAuth;
    event.waitUntil?.(writeDeliveryAuthIdb(event.data.deliveryAuth));
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache account/admin shells or Authorization-bearing requests.
  // Firebase Auth keeps ID tokens in IndexedDB, not in these document responses.
  if (isPrivatePath(url.pathname) || request.headers.has('Authorization')) {
    event.respondWith(networkOnly(request));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstDocument(request));
    return;
  }

  if (url.pathname.startsWith('/_astro/')) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (url.pathname.startsWith('/pagefind/') || url.pathname === '/sw.js') {
    event.respondWith(networkFirstAsset(request));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});

/**
 * Single reliable display path for every push event, including cold starts where
 * Firebase's onBackgroundMessage is registered only after this event has begun.
 * onBackgroundMessage may also call showPushNotification on a warm worker;
 * handledPushIds ensures exactly one system notification per payload.
 */
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      if (!event.data) {
        await ensureFirebaseMessagingReady();
        return;
      }
      let payload;
      try {
        payload = event.data.json();
      } catch {
        await ensureFirebaseMessagingReady();
        return;
      }
      // Display from this event immediately — do not wait for async messaging init
      // and do not defer to a listener that was not registered when the event started.
      const display = showPushNotification(payload);
      const ready = ensureFirebaseMessagingReady();
      await Promise.all([display, ready]);
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const href = sanitizeNotificationHref(event.notification?.data?.href) || '/account/notifications/';
  const target = new URL(href, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client && client.url.startsWith(self.location.origin)) {
          client.navigate(target);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return undefined;
    }),
  );
});

function isPrivatePath(pathname) {
  return pathname === '/account' || pathname.startsWith('/account/') || pathname === '/admin' || pathname.startsWith('/admin/');
}

function sanitizeNotificationHref(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/')) return null;
  if (trimmed.startsWith('//')) return null;
  if (trimmed.includes('://')) return null;
  if (trimmed.includes('\\')) return null;
  if (/[\s<>"]/.test(trimmed)) return null;
  if (trimmed.length > 500) return null;
  return trimmed;
}

function isValidFirebaseConfig(config) {
  return Boolean(
    config &&
      typeof config === 'object' &&
      typeof config.apiKey === 'string' &&
      config.apiKey &&
      typeof config.projectId === 'string' &&
      config.projectId &&
      typeof config.appId === 'string' &&
      config.appId &&
      typeof config.messagingSenderId === 'string' &&
      config.messagingSenderId,
  );
}

async function loadBuildFirebaseConfig() {
  try {
    const response = await fetch(FIREBASE_SW_CONFIG_URL, { cache: 'no-store' });
    if (!response.ok) return null;
    const config = await response.json();
    return isValidFirebaseConfig(config) ? config : null;
  } catch {
    return null;
  }
}

async function ensureFirebaseMessagingReady() {
  if (messagingInitialized) return true;
  if (messagingConfigPromise) return messagingConfigPromise;
  messagingConfigPromise = (async () => {
    const config = await loadBuildFirebaseConfig();
    if (config) initFirebaseMessaging(config);
    return messagingInitialized;
  })().finally(() => {
    messagingConfigPromise = null;
  });
  return messagingConfigPromise;
}

function pushDedupeKey(payload) {
  const data = payload?.data || {};
  return (
    data.deliveryKey ||
    data.messageId ||
    payload?.messageId ||
    payload?.fcmMessageId ||
    `${data.title || ''}|${data.body || ''}|${data.href || ''}`
  );
}

function isValidDeliveryAuth(value) {
  return typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/i.test(value);
}

function openDeliveryAuthDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const request = indexedDB.open(DELIVERY_AUTH_DB, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(DELIVERY_AUTH_STORE)) {
          db.createObjectStore(DELIVERY_AUTH_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readDurableDeliveryAuth() {
  if (deliveryAuthForceReadFailure) return null;
  if (deliveryAuthTestStoreEnabled) return deliveryAuthTestValue;

  const db = await openDeliveryAuthDb();
  // Fail closed: missing IndexedDB or open failure never authorizes from cache.
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DELIVERY_AUTH_STORE, 'readonly');
      tx.onabort = () => resolve(null);
      tx.onerror = () => resolve(null);
      const request = tx.objectStore(DELIVERY_AUTH_STORE).get(DELIVERY_AUTH_KEY);
      request.onsuccess = () => {
        resolve(isValidDeliveryAuth(request.result) ? request.result : null);
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readLocalDeliveryAuth() {
  if (deliveryAuthMemory !== undefined) return deliveryAuthMemory;
  const value = await readDurableDeliveryAuth();
  deliveryAuthMemory = value;
  return value;
}

async function writeDeliveryAuthIdb(value) {
  if (!isValidDeliveryAuth(value)) return;
  if (deliveryAuthTestStoreEnabled) deliveryAuthTestValue = value;
  const db = await openDeliveryAuthDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(DELIVERY_AUTH_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
      tx.objectStore(DELIVERY_AUTH_STORE).put(value, DELIVERY_AUTH_KEY);
    } catch {
      resolve();
    }
  });
}

async function clearDeliveryAuthIdb() {
  if (deliveryAuthTestStoreEnabled) deliveryAuthTestValue = null;
  const db = await openDeliveryAuthDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(DELIVERY_AUTH_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
      tx.objectStore(DELIVERY_AUTH_STORE).delete(DELIVERY_AUTH_KEY);
    } catch {
      resolve();
    }
  });
}

async function payloadAuthorizedForDisplay(payload) {
  const data = payload?.data || {};
  const payloadAuth = data.deliveryAuth;
  if (!isValidDeliveryAuth(payloadAuth)) return false;
  // Always re-read IndexedDB so a tab logout that cleared durable auth cannot
  // be defeated by a stale in-memory value in this worker.
  deliveryAuthMemory = undefined;
  const localAuth = await readLocalDeliveryAuth();
  return Boolean(localAuth && localAuth === payloadAuth);
}

async function showPushNotification(payload) {
  if (!(await payloadAuthorizedForDisplay(payload))) {
    return;
  }

  const key = pushDedupeKey(payload);
  if (key && handledPushIds.has(key)) return;
  if (key) {
    handledPushIds.add(key);
    // Bound memory for long-lived workers.
    if (handledPushIds.size > 200) {
      const first = handledPushIds.values().next().value;
      handledPushIds.delete(first);
    }
  }

  const data = payload.data || {};
  const title = data.title || payload.notification?.title || '1907.fyi';
  const body = data.body || payload.notification?.body || '';
  const href = sanitizeNotificationHref(data.href);
  await self.registration.showNotification(title, {
    body,
    // The color icon is the one branded image. Without it, Chrome on Android draws a letter tile instead.
    icon: '/icons/icon-192.png',
    // Android paints the badge solid white, so it must be a transparent silhouette, never the color icon.
    badge: '/icons/notification-badge-96.png',
    data: { href },
    tag: data.deliveryKey || title,
    renotify: false,
  });
}

function initFirebaseMessaging(config) {
  if (messagingInitialized) return;
  if (!isValidFirebaseConfig(config)) return;
  if (!firebaseScriptsLoaded || !self.firebase) return;
  try {
    if (!self.firebase.apps.length) self.firebase.initializeApp(config);
    const messaging = self.firebase.messaging();
    messaging.onBackgroundMessage((payload) => showPushNotification(payload));
    messagingInitialized = true;
  } catch {
    // Push listener remains as the sole display path when messaging init fails.
  }
}

async function networkOnly(request) {
  try {
    return await fetch(request);
  } catch {
    if (request.mode === 'navigate') {
      const offline = await caches.match('/offline/');
      if (offline) return offline;
    }
    return new Response('This page requires a network connection and is not cached.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function networkFirstDocument(request) {
  const cache = await caches.open(PAGES);
  try {
    const response = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
    if (response && response.ok) await cache.put(request, response.clone());
    if (response) return response;
  } catch {
    // Fall through to a cached page or the offline shell.
  }

  const cached = await cache.match(request);
  if (cached) return cached;
  const offline = await caches.match('/offline/');
  if (offline) return offline;
  return new Response('You are offline. Open 1907.fyi again when you have a connection.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

async function networkFirstAsset(request) {
  const cache = await caches.open(ASSETS);
  try {
    const response = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
    if (response && response.ok) await cache.put(request, response.clone());
    if (response) return response;
  } catch {
    // Use the cached asset when the network fails.
  }
  const cached = await cache.match(request);
  if (cached) return cached;
  return new Response('', { status: 504 });
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSETS);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(ASSETS);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => undefined);

  if (cached) return cached;
  const response = await network;
  if (response) return response;
  return new Response('', { status: 504 });
}

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Expose internals for behavioral unit tests (Node / jsdom harness).
self.__1907SwTest = {
  isValidFirebaseConfig,
  sanitizeNotificationHref,
  isPrivatePath,
  pushDedupeKey,
  showPushNotification,
  initFirebaseMessaging,
  ensureFirebaseMessagingReady,
  payloadAuthorizedForDisplay,
  get messagingInitialized() {
    return messagingInitialized;
  },
  get firebaseScriptsLoaded() {
    return firebaseScriptsLoaded;
  },
  get deliveryAuthMemory() {
    return deliveryAuthMemory;
  },
  setDeliveryAuthMemory(value) {
    deliveryAuthTestStoreEnabled = true;
    deliveryAuthForceReadFailure = false;
    deliveryAuthMemory = value;
    deliveryAuthTestValue = typeof value === 'string' ? value : null;
  },
  /** Test-only: leave durable cleared while seeding a stale memory mirror. */
  seedStaleDeliveryAuthMemory(value) {
    deliveryAuthTestStoreEnabled = true;
    deliveryAuthForceReadFailure = false;
    deliveryAuthTestValue = null;
    deliveryAuthMemory = value;
  },
  /** Test-only: simulate IndexedDB open/read failure (fail closed). */
  forceDeliveryAuthReadFailure(enabled) {
    deliveryAuthForceReadFailure = Boolean(enabled);
  },
  resetDedupe() {
    handledPushIds.clear();
  },
  resetMessagingState() {
    messagingInitialized = false;
    messagingConfigPromise = null;
    handledPushIds.clear();
    deliveryAuthMemory = undefined;
    deliveryAuthTestStoreEnabled = false;
    deliveryAuthTestValue = null;
    deliveryAuthForceReadFailure = false;
  },
};
