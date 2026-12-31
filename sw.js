/* E-JABATAN — Service Worker
   - File aplikasi: NETWORK-FIRST dengan validasi ulang (cache:'no-cache') → setelah deploy, muat ulang pertama langsung
     memakai versi baru. Cache hanya dipakai bila offline / jaringan lambat (>4 dtk).
   - Pemasangan memakai cache:'reload' (melewati cache HTTP GitHub Pages ±10 menit) dan langsung aktif (skipWaiting).
   - Font & pustaka CDN: cache-first.
   - script.google.com (API) dan login Google: TIDAK PERNAH di-cache (data selalu dari server / IndexedDB aplikasi). */
const VERSI = 'ejabatan-v3.5.0';
const STATIS = ['./', './index.html', './css/style.css', './js/config.js', './js/api.js', './js/xlsx-io.js', './js/app.js',
  './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/favicon.png'];
const BATAS_JARINGAN_MS = 4000;

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSI)
      .then((c) => c.addAll(STATIS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSI).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

function denganBatas(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (err) => { clearTimeout(t); reject(err); });
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // API & login Google: selalu langsung ke jaringan, tidak pernah di-cache
  if (url.hostname.endsWith('script.google.com') || url.hostname.endsWith('googleusercontent.com') || url.hostname === 'accounts.google.com' ||
    (url.hostname.endsWith('gstatic.com') && url.pathname.indexOf('/gsi/') === 0)) return;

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

  // File aplikasi → network-first (validasi ulang ke server), cadangan: cache
  e.respondWith((async () => {
    const c = await caches.open(VERSI);
    try {
      const res = await denganBatas(fetch(req.url, { cache: 'no-cache' }), BATAS_JARINGAN_MS);
      if (res.ok) c.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') { const idx = await c.match('./index.html'); if (idx) return idx; }
      return Response.error();
    }
  })());
});
