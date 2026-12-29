'use strict';
/* Przystanek Leśna — service worker.
   Kod gry (HTML/JS/CSS): network-first, żeby poprawki docierały od razu;
   cache tylko jako fallback offline. Grafiki: cache-first (szybko i offline). */
const CACHE = 'przystanek-lesna-v1.0.2';
const CORE = ['./', 'index.html', 'styles.css', 'game.js'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(CORE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const isCode = /\.(html|js|css)$/.test(url.pathname) || url.pathname.endsWith('/');
  if (isCode) {
    // Network-first: zawsze świeży kod, cache tylko gdy brak sieci.
    event.respondWith(
      fetch(event.request).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, copy));
        }
        return res;
      }).catch(() => caches.match(event.request, { ignoreSearch: true }))
    );
  } else {
    // Grafiki: cache-first, w tle odświeżanie z sieci.
    event.respondWith(
      caches.match(event.request).then(hit => {
        const net = fetch(event.request).then(res => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(event.request, copy));
          }
          return res;
        }).catch(() => hit);
        return hit || net;
      })
    );
  }
});
