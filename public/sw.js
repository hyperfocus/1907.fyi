/* STRATEGY: network-first for documents.
   Online visits always prefer a fresh response so governance pages do not stay stale.
   Previously opened pages remain available if the network fails.
   Hashed build assets are cache-first. The search index is revalidated.
   Authenticated shells (/account/, /admin/) and credentialed responses are never cached.
   Firebase Cloud Messaging reuses this worker — do not register a second service worker. */

const CACHE_VERSION = 'v4';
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

self.addEventListener('push', (event) => {
  event.waitUntil(
    ensureFirebaseMessagingReady().then(() => {
      // Compat messaging may already display via onBackgroundMessage.
      // When the payload arrives as a raw push without that path, show it here.
      if (!event.data) return undefined;
      let payload;
      try {
        payload = event.data.json();
      } catch {
        return undefined;
      }
      const data = payload.data || {};
      if (!data.title && !payload.notification?.title) return undefined;
      // Prefer the Firebase messaging handler when it is already active.
      if (messagingInitialized) return undefined;
      return showPushNotification(payload);
    }),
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

let messagingInitialized = false;
let messagingInitPromise = null;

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
  if (messagingInitPromise) return messagingInitPromise;
  messagingInitPromise = (async () => {
    const config = await loadBuildFirebaseConfig();
    if (config) initFirebaseMessaging(config);
    return messagingInitialized;
  })().finally(() => {
    messagingInitPromise = null;
  });
  return messagingInitPromise;
}

function showPushNotification(payload) {
  const data = payload.data || {};
  const title = data.title || payload.notification?.title || '1907.fyi';
  const body = data.body || payload.notification?.body || '';
  const href = sanitizeNotificationHref(data.href);
  return self.registration.showNotification(title, {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { href },
    tag: data.deliveryKey || title,
    renotify: false,
  });
}

function initFirebaseMessaging(config) {
  if (messagingInitialized) return;
  if (!isValidFirebaseConfig(config)) return;
  if (typeof importScripts !== 'function') return;
  try {
    importScripts(
      'https://www.gstatic.com/firebasejs/12.16.0/firebase-app-compat.js',
      'https://www.gstatic.com/firebasejs/12.16.0/firebase-messaging-compat.js',
    );
    if (!self.firebase) return;
    if (!self.firebase.apps.length) self.firebase.initializeApp(config);
    const messaging = self.firebase.messaging();
    messaging.onBackgroundMessage((payload) => showPushNotification(payload));
    messagingInitialized = true;
  } catch {
    // Raw push listener remains as a cold-start fallback.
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
