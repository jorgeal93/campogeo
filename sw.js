const CACHE_NAME = 'campoforest-v0.3.0';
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
    keys.filter((key) => key !== CACHE_NAME && key !== TILE_CACHE && key !== LIB_CACHE).map((key) => caches.delete(key))
  )));
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith((async () => {
    const tileCache = await caches.open(TILE_CACHE);
    const offlineTile = await tileCache.match(event.request);
    if (offlineTile) return offlineTile;

    const appCached = await caches.match(event.request);
    if (appCached) return appCached;

    try {
      const response = await fetch(event.request);
      if (response.ok && event.request.url.startsWith(self.location.origin)) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
      } else if (response.ok && event.request.url.includes('unpkg.com/leaflet@1.9.4/')) {
        const copy = response.clone();
        caches.open(LIB_CACHE).then((cache) => cache.put(event.request, copy));
      }
      return response;
    } catch {
      if (event.request.mode === 'navigate') return caches.match('./index.html');
      return new Response('', { status: 504, statusText: 'Offline' });
    }
  })());
});
