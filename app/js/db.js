// Dünne Hülle um IndexedDB: "cards" = Sammlung, "kv" = Einstellungen/Caches.
let dbp;
const open = () => dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('kartenarchiv', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('cards', { keyPath: 'key' }); r.result.createObjectStore('kv'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
// Meldet Änderungen an Karten, Ordnern, Decks und Stapel (für die automatische Sicherung)
const SYNC = new Set(['folders', 'decks', 'stack']);
let heard = () => {};
export const listen = fn => { heard = fn; };
async function tx(store, mode, fn, key) {
  const t = (await open()).transaction(store, mode);
  const req = fn(t.objectStore(store));
  return new Promise((ok, no) => {
    t.oncomplete = () => { ok(req?.result); if (mode === 'readwrite' && (store === 'cards' || SYNC.has(key))) heard(); }; t.onabort = t.onerror = () => no(t.error);
  });
}
export const allCards = () => tx('cards', 'readonly', s => s.getAll());
export const putCards = list => tx('cards', 'readwrite', s => { list.forEach(c => s.put(c)); });
export const replaceCards = list => tx('cards', 'readwrite', s => { s.clear(); list.forEach(c => s.put(c)); });
export const delCard = key => tx('cards', 'readwrite', s => { s.delete(key); });
export const clearCards = () => tx('cards', 'readwrite', s => { s.clear(); });
export const get = k => tx('kv', 'readonly', s => s.get(k));
export const set = (k, v) => tx('kv', 'readwrite', s => { s.put(v, k); }, k);
