/* Keeps the app opening without reception. App files: network first. Map tiles: cached as you see them. */
const APP = 'tarmac-app-2', MAP = 'tarmac-map-1';
const FILES = ['./', 'app.css', 'app.js', 'engine.js', 'manifest.webmanifest', 'icon-192.png', 'lib/maplibre-gl.js', 'lib/maplibre-gl.css',
  'lib/barlow-condensed-latin-600-normal.woff2', 'lib/barlow-condensed-latin-700-normal.woff2', 'lib/barlow-latin-500-normal.woff2', 'lib/barlow-latin-600-normal.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(APP).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('tarmac-') && n !== APP && n !== MAP).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET') return;
  if (u.origin === location.origin) {
    const lib = u.pathname.includes('/lib/');
    e.respondWith((async () => {
      const c = await caches.open(APP), hit = await c.match(e.request, { ignoreSearch: true });
      if (lib && hit) return hit;
      try { const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; } catch (x) { return hit || (e.request.mode === 'navigate' && await c.match('./')) || Response.error(); }
    })());
  } else if (u.hostname === 'tiles.openfreemap.org') {
    e.respondWith((async () => {
      const c = await caches.open(MAP), hit = await c.match(e.request); if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok) { c.put(e.request, r.clone()).catch(() => {}); if (Math.random() < .02) c.keys().then(k => k.slice(0, Math.max(0, k.length - 1200)).forEach(q => c.delete(q))); }
      return r;
    })());
  }
});
