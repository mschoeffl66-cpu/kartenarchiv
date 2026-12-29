const V = 'app-1', HEAVY = 'ocr-1';
const SHELL = ['./', 'style.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'vendor/tesseract.esm.min.js', ...['app', 'db', 'match', 'scryfall', 'ocr', 'csv', 'prices'].map(f => `js/${f}.js`)];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== HEAVY).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const heavy = u.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const c = await caches.open(heavy ? HEAVY : V);
    const hit = await c.match(e.request, { ignoreSearch: true });
    if (heavy && hit) return hit; // Texterkennung: einmal laden, dann offline
    try { const r = await (heavy ? fetch(e.request) : fetch(e.request.url, { cache: 'no-cache' })); if (r.ok) e.waitUntil(c.put(e.request, r.clone())); return r; } // Rest: immer aktuell, offline aus dem Cache
    catch (err) { if (hit) return hit; throw err; }
  })());
});
