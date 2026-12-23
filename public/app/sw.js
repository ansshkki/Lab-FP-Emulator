// Keeps the app's own files available, so it opens instantly and can explain when the server is unreachable.
// API calls are never cached: punches always need the server.
const CACHE = 'lab-attendance-v4';
const SHELL = ['./', './index.html', './app.js', './style.css', '../shared/history.js', '../shared/history.css', '../shared/dates.js',
  '../shared/theme.css', '../shared/logo.svg', '../shared/fonts/cairo-arabic.woff2', '../shared/fonts/cairo-latin.woff2', './manifest.webmanifest', './icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Network first (always the latest version), cached copy when the server is unreachable.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
