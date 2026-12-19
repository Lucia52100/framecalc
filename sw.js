/* 取景尺 Framecalc offline shell. Same-origin static assets only. */
'use strict';

const CACHE = 'framecalc-v1.1.0-r1';
const CORE = [
  './',
  './index.html',
  './styles.css',
  './assets/fonts/noto-sans-sc.woff2',
  './src/calc.js',
  './src/app.js',
  './manifest.webmanifest',
  './assets/favicon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png',
  './docs/GUIDE.html',
  './docs/guide.css',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(CORE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('framecalc-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) {
      // Serve immediately, then refresh a changed copy for the next visit.
      event.waitUntil(
        fetch(request).then((response) => {
          if (response && response.ok && response.type === 'basic') return cache.put(request, response.clone());
          return undefined;
        }).catch(() => undefined),
      );
      return cached;
    }
    try {
      const response = await fetch(request);
      if (response && response.ok && response.type === 'basic') await cache.put(request, response.clone());
      return response;
    } catch (error) {
      if (request.mode === 'navigate') {
        const shell = await cache.match('./index.html');
        if (shell) return shell;
      }
      return new Response('此资源尚未缓存，当前离线。', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});
