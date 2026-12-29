// client/public/serviceWorker.js

// __BUILD_ID__ is replaced with a unique id by the build (see the
// inject-sw-build-id plugin in vite.config.js), so every deploy purges the
// previous caches automatically (old caches are deleted in the activate
// handler). No manual bump needed. In dev the placeholder stays as-is,
// which simply behaves like the old constant name.
const CACHE_NAME = 'traveler-__BUILD_ID__';

// The app shell: index.html plus every file the build produced. The list is
// written into this file by the build (inject-sw-build-id in vite.config.js),
// so each service worker version precaches exactly the files of its own build
// and the app can start with no network straight after install.
//
// Without this the shell was only cached as a side effect of later page
// loads, and each deploy threw that cache away: an offline start then landed
// on the "You're offline" page even though the trips were saved on the device.
//
// Online, navigations are still network-first (see below), so a precached
// index.html never keeps anyone on an old build.
const SHELL_URL = '/index.html';
const BUILD_FILES = self.__PRECACHE_MANIFEST__ || [];
const PRECACHE_URLS = [
  ...new Set([
    SHELL_URL,
    '/offline.html',
    '/manifest.json',
    '/logo.svg',
    ...BUILD_FILES
  ])
];

// How long a navigation may wait for the network before the cached shell is
// used instead (captive portals and one-bar connections hang, they don't fail)
const NAVIGATION_TIMEOUT_MS = 4000;

// File extensions that should use stale-while-revalidate (cache + background update)
const STATIC_EXTENSIONS = ['.js', '.css', '.woff', '.woff2', '.ttf', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp'];

// Check if a URL is for static assets
function isStaticAsset(url) {
  return STATIC_EXTENSIONS.some(ext => url.pathname.endsWith(ext));
}

// Check if request is for navigation (HTML pages)
function isNavigationRequest(request) {
  return request.mode === 'navigate' ||
    (request.method === 'GET' && request.headers.get('accept')?.includes('text/html'));
}

// Install: Pre-cache essential files only (fault-tolerant)
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async (cache) => {
        // Cache each file individually so one failure doesn't break everything
        const cachePromises = PRECACHE_URLS.map(async (url) => {
          try {
            // Hashed build files never change under the same name, so the
            // browser's own cache may serve them. Everything else is fetched
            // fresh: this is a new build's shell.
            const hashed = url.startsWith('/assets/');
            await cache.add(hashed ? url : new Request(url, { cache: 'reload' }));
          } catch (error) {
            console.warn(`[SW] Failed to cache ${url}:`, error.message);
          }
        });
        return Promise.all(cachePromises);
      })
      .then(() => {
        // Skip waiting to activate immediately
        return self.skipWaiting();
      })
  );
});

// Activate: Clean up old caches and take control immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((cacheName) => {
            if (cacheName !== CACHE_NAME) {
              return caches.delete(cacheName);
            }
          })
        );
      })
      .then(() => {
        // Take control of all pages immediately
        return self.clients.claim();
      })
  );
});

// Fetch: Use appropriate strategy based on request type
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Skip cross-origin requests
  // Exact match: a prefix test would also accept e.g. https://app.example.com.evil.net
  if (url.origin !== self.location.origin) {
    return;
  }

  // Skip API calls - always go to network
  if (url.pathname.startsWith('/api/') || event.request.method !== 'GET') {
    return;
  }

  // Skip uploaded files - always fetch fresh
  if (url.pathname.startsWith('/uploads/')) {
    return;
  }

  // Strategy 1: Navigation requests (HTML) - Network first, cache fallback
  if (isNavigationRequest(event.request)) {
    event.respondWith(networkFirstWithCacheFallback(event.request));
    return;
  }

  // Strategy 2: Static assets - Stale-while-revalidate
  if (isStaticAsset(url)) {
    event.respondWith(staleWhileRevalidate(event.request));
    return;
  }

  // Default: Network only (don't cache unknown content)
  event.respondWith(fetch(event.request));
});

// Navigations: network first, the cached app shell as fallback.
//
// This is a single-page app: every route is served by the same index.html, so
// the fallback is that ONE cached shell whatever URL was asked for (a phone
// reloading /trips/<id>/today offline must not get the offline page just
// because only "/" had ever been loaded). The shell is also used when the
// network answers with a gateway error (the server is down behind its proxy)
// or does not answer in time.
async function networkFirstWithCacheFallback(request) {
  const cache = await caches.open(CACHE_NAME);
  const shell = await cache.match(SHELL_URL);

  try {
    const networkResponse = await (shell
      ? fetchWithTimeout(request, NAVIGATION_TIMEOUT_MS)
      : fetch(request));

    if (networkResponse.status >= 500 && shell) {
      return shell;
    }

    // Keep the shell current between deploys. Public share pages are
    // skipped: the server adds that trip's title and preview tags to them.
    const path = new URL(request.url).pathname;
    const isPlainShell = !path.startsWith('/trip/public/') && path !== '/offline.html';
    if (networkResponse.ok && isHtml(networkResponse) && isPlainShell) {
      cache.put(SHELL_URL, networkResponse.clone());
    }

    return networkResponse;
  } catch {
    if (shell) return shell;

    // No shell yet: the offline page. The precache is fault-tolerant, so
    // offline.html may be missing — never respondWith(undefined).
    return (await caches.match('/offline.html')) ||
      new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  }
}

function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('navigation timeout')), ms);
    fetch(request).then(
      (response) => { clearTimeout(timer); resolve(response); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

function isHtml(response) {
  return (response.headers.get('content-type') || '').includes('text/html');
}

// Stale-while-revalidate: Return cache immediately, update in background
async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  // ignoreVary: the server marks every response "Vary: Origin" (its CORS
  // layer), and the page's own <script crossorigin> / <link crossorigin>
  // requests carry an Origin header while the precache requests do not.
  // Honouring Vary would make every precached build file a cache miss.
  const cachedResponse = await cache.match(request, { ignoreVary: true });

  // Always fetch in background to update cache
  const fetchPromise = fetch(request)
    .then((networkResponse) => {
      // Never store an HTML page under a script/style/image URL: a server
      // answering a missing asset with the app shell would otherwise poison
      // the cache and break the app until the next deploy.
      if (networkResponse.ok && !isHtml(networkResponse)) {
        cache.put(request, networkResponse.clone());
      }
      return networkResponse;
    })
    .catch(() => {
      // Network failed, but we might have cache
      return null;
    });

  // Return cached version immediately if available
  if (cachedResponse) {
    return cachedResponse;
  }

  // No cache, wait for network
  const networkResponse = await fetchPromise;
  if (networkResponse) {
    return networkResponse;
  }

  // Both failed
  return new Response('Resource unavailable offline', {
    status: 503,
    headers: { 'Content-Type': 'text/plain' }
  });
}