// Scryfall-Client. Limits laut Doku: Suche/named/collection 2 pro Sekunde, Rest 10 pro Sekunde.
import * as db from './db.js';
const API = 'https://api.scryfall.com';
let chain = Promise.resolve(), pauseUntil = 0;
const wait = ms => new Promise(r => setTimeout(r, ms));
export class OfflineError extends Error {}

function request(path, body) {
  const slow = /^\/cards\/(search|named|collection)/.test(path);
  const job = chain.then(async () => {
    if (Date.now() < pauseUntil) throw new OfflineError('Scryfall bremst gerade. Bitte in einer Minute noch einmal versuchen.');
    let r;
    try {
      r = await fetch(API + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) } : { headers: { Accept: 'application/json' } });
    } catch { throw new OfflineError('Keine Verbindung zu Scryfall. Internet prüfen.'); }
    if (r.status === 429) { pauseUntil = Date.now() + 60000; throw new OfflineError('Zu viele Anfragen. Scryfall pausiert für eine Minute.'); }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Scryfall meldet Fehler ${r.status}.`);
    return r.json();
  });
  chain = job.catch(() => {}).then(() => wait(slow ? 550 : 110));
  return job;
}

async function cached(key, days, load) {
  const c = await db.get(key);
  if (c && Date.now() - c.at < days * 864e5) return c.data;
  try { const data = await load(); await db.set(key, { at: Date.now(), data }); return data; }
  catch (e) { if (c) return c.data; throw e; }
}
export const cardNames = () => cached('names', 7, async () => (await request('/catalog/card-names')).data);
export const sets = () => cached('sets', 7, async () => (await request('/sets')).data.filter(s => !s.digital).map(s => ({ code: s.code, name: s.name, size: s.printed_size ?? s.card_count })));

export const bySetNumber = (set, nr) => request(`/cards/${encodeURIComponent(set)}/${encodeURIComponent(nr)}`);
export const inLanguage = (set, nr, lang) => request(`/cards/${encodeURIComponent(set)}/${encodeURIComponent(nr)}/${lang}`);
const search = async (q, extra = '') => (await request(`/cards/search?q=${encodeURIComponent(q)}${extra}`))?.data ?? [];
export const printsOf = card => search(`oracleid:${card.oracle_id ?? card.card_faces?.[0]?.oracle_id} game:paper`, '&unique=prints&order=released');
export const printsByName = name => search(`!"${name.replace(/"/g, '')}" game:paper`, '&unique=prints&order=released');
export const byForeignName = (words, lang) => search(`lang:${lang} game:paper ${words.map(w => `name:"${w}"`).join(' ')}`, '&unique=prints&order=released');

export async function lookup(identifiers) {
  const out = [];
  for (let i = 0; i < identifiers.length; i += 75) out.push(...(await request('/cards/collection', { identifiers: identifiers.slice(i, i + 75) }))?.data ?? []);
  return out;
}
export const collection = async ids => new Map((await lookup(ids.map(id => ({ id })))).map(c => [c.id, c]));
export const image = (c, size = 'normal') => (c.image_uris ?? c.card_faces?.[0]?.image_uris)?.[size] ?? '';
export const printedName = c => c.printed_name ?? (c.card_faces?.[0]?.printed_name ? c.card_faces.map(f => f.printed_name ?? f.name).join(' // ') : null);
