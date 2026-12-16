/* STRATEGY: network-first for documents.
   Online visits always prefer a fresh response so governance pages do not stay stale.
   Previously opened pages remain available if the network fails.
   Hashed build assets are cache-first. The search index is revalidated.
   Authenticated shells (/account/, /admin/) and credentialed responses are never cached. */

const CACHE_VERSION = 'v3';
const PRECACHE = `1907-precache-${CACHE_VERSION}`;
const PAGES = `1907-pages-${CACHE_VERSION}`;
const ASSETS = `1907-assets-${CACHE_VERSION}`;
const CURRENT_CACHES = [PRECACHE, PAGES, ASSETS];
const NETWORK_TIMEOUT_MS = 4000;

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
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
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

function isPrivatePath(pathname) {
  return pathname === '/account' || pathname.startsWith('/account/') || pathname === '/admin' || pathname.startsWith('/admin/');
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
