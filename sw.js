const CACHE_NAME = 'campoforest-v0.3.1';
const TILE_CACHE = 'inventario-campo-map-tiles-v1';
const LIB_CACHE = 'campoforest-libraries-v1';
const APP_SHELL = [
  './', './index.html', './style.css', './parser.js', './script.js',
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys
      .filter((key) => key !== CACHE_NAME && key !== TILE_CACHE && key !== LIB_CACHE)
      .map((key) => caches.delete(key))
  )));
  self.clients.claim();
});

async function networkFirst(request, cacheName, fallback) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || fallback;
  }
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  event.respondWith((async () => {
    const tileCache = await caches.open(TILE_CACHE);
    const offlineTile = await tileCache.match(event.request);
    if (offlineTile) return offlineTile;

    if (event.request.mode === 'navigate') {
      const fallback = await caches.match('./index.html');
      return networkFirst(event.request, CACHE_NAME, fallback);
    }

    const url = new URL(event.request.url);
    if (url.origin === self.location.origin) {
      const cached = await caches.match(event.request);
      try {
        const response = await fetch(event.request);
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      } catch {
        return cached || new Response('', { status: 504, statusText: 'Offline' });
      }
    }

    if (url.hostname === 'unpkg.com') {
      const fallback = await caches.open(LIB_CACHE).then((cache) => cache.match(event.request));
      return networkFirst(event.request, LIB_CACHE, fallback || new Response('', { status: 504, statusText: 'Offline' }));
    }

    try {
      return await fetch(event.request);
    } catch {
      return new Response('', { status: 504, statusText: 'Offline' });
    }
  })());
});
