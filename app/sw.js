const V = 'app-6', HEAVY = 'ocr-1';
const SHELL = ['./', 'style.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'fonts/alegreya-latin-700-normal.woff2', 'fonts/alegreya-latin-800-normal.woff2', 'vendor/tesseract.esm.min.js', ...['app', 'db', 'match', 'scryfall', 'ocr', 'csv', 'prices', 'ui', 'model', 'decks', 'deckrules', 'builder', 'suggest', 'photo', 'cloud', 'auth', 'config'].map(f => `js/${f}.js`)];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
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
