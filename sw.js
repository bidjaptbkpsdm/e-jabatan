/* E-JABATAN — Service Worker
   - File aplikasi: stale-while-revalidate (buka instan dari cache, pembaruan diambil di latar belakang)
   - Font & pustaka CDN: cache-first
   - script.google.com (API): TIDAK PERNAH di-cache (data selalu dari server / IndexedDB aplikasi) */
const VERSI = 'ejabatan-v3.2.0';
const STATIS = ['./', './index.html', './css/style.css', './js/config.js', './js/api.js', './js/xlsx-io.js', './js/app.js',
  './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/favicon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSI).then((c) => c.addAll(STATIS)));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSI).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // API & login Google: selalu langsung ke jaringan, tidak pernah di-cache
  if (url.hostname.endsWith('script.google.com') || url.hostname.endsWith('googleusercontent.com') || url.hostname === 'accounts.google.com' || url.hostname.endsWith('gstatic.com') && url.pathname.indexOf('/gsi/') === 0) return;

  // Font & pustaka CDN → cache-first
  if (url.origin !== location.origin) {
    e.respondWith(caches.open(VERSI).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      try { const res = await fetch(req); if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; }
      catch (err) { return hit || Response.error(); }
    }));
    return;
  }

  // File aplikasi → stale-while-revalidate
  e.respondWith(caches.open(VERSI).then(async (c) => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
