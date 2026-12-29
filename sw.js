'use strict';
/* Przystanek Leśna — service worker: gra działa offline po pierwszym wczytaniu.
   Strategia: cache-first dla plików gry, network-first dla reszty (grafiki). */
const CACHE = 'przystanek-lesna-v1.0.1';
const CORE = ['./', 'index.html', 'styles.css', 'game.js', 'README.md'];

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
  const isCore = CORE.some(p => url.pathname.endsWith(p.replace('./', '/')) || url.pathname.endsWith('/'));
  if (isCore) {
    event.respondWith(
      caches.match(event.request).then(hit => hit || fetch(event.request).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(cache => cache.put(event.request, copy));
        return res;
      }))
    );
  } else {
    // Grafiki assets/ i inne: najpierw sieć (świeże wersje), potem cache (offline).
    event.respondWith(
      fetch(event.request).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put(event.request, copy));
        }
        return res;
      }).catch(() => caches.match(event.request))
    );
  }
});
