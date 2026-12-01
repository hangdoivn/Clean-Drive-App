// Clean Drive service worker: makes the installed app open instantly and work offline
// with the last Drive index (which lives in IndexedDB, not here).
//
// - Page loads: network first (so a deploy shows up right away), cached shell when offline.
// - /assets/*: cache first. Vite fingerprints these files, so a cached copy never goes stale.
// - Icons / manifest: served from cache and refreshed in the background.
// - Google APIs and sign-in are cross-origin and never touched.

const SHELL_CACHE = 'clean-drive-shell-v1';
const ASSET_CACHE = 'clean-drive-assets-v1';
const SHELL_URLS = ['/clean-drive', '/'];
const MAX_ASSETS = 80;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== SHELL_CACHE && key !== ASSET_CACHE).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

async function trimAssets() {
  const cache = await caches.open(ASSET_CACHE);
  const keys = await cache.keys();
  // Oldest first: drop old fingerprinted bundles left behind by earlier deploys.
  for (const request of keys.slice(0, Math.max(0, keys.length - MAX_ASSETS))) await cache.delete(request);
}

const SLOW_NETWORK_MS = 2500;

async function pageResponse(request) {
  const cache = await caches.open(SHELL_CACHE);
  const key = new URL(request.url).pathname === '/' ? '/' : '/clean-drive';
  const network = fetch(request).then((response) => {
    if (response.ok) cache.put(key, response.clone());
    return response;
  });
  network.catch(() => undefined);
  // On a slow phone connection, open from the cached shell instead of a blank screen;
  // the network copy still lands in the cache for the next launch.
  const slow = new Promise((resolve) => setTimeout(resolve, SLOW_NETWORK_MS)).then(() => cache.match(key));
  try {
    const first = await Promise.race([network, slow]);
    return first || await network;
  } catch (error) {
    const cached = await cache.match(key);
    if (cached) return cached;
    throw error;
  }
}

async function assetResponse(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    trimAssets();
  }
  return response;
}

async function staticResponse(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => cached);
  return cached || refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(pageResponse(request));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(assetResponse(request));
  } else if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest' || url.pathname === '/favicon.svg') {
    event.respondWith(staticResponse(request));
  }
});
