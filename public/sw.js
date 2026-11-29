// Service worker: makes the app open with no connection.
//
// App files are "network first": when online you always get the latest version
// (no cache-busting needed after a deploy); if the network is down or slow (3s),
// the cached copy is used. Fetches skip the browser's HTTP cache ('no-cache' =
// always ask the server, which answers 304 if nothing changed), so a stale copy
// can't sneak in after a deploy.

// Named per copy (live vs kirk.is/staging/...), since both share kirk.is's cache storage.
const CACHE = 'doodle-shell:' + self.registration.scope;
const SHELL = ['./', 'index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'icon.svg', 'icons.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  // Drop the cache from before staging existed (it had one shared name).
  e.waitUntil(caches.delete('doodle-shell').then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(networkFirst(e.request));
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(request, { cache: 'no-cache' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 3000)),
    ]);
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    return cached || Response.error();
  }
}
