// Baut app/data/decks.json: veröffentlichte Decklisten in kompakter Form für den Deckbauer.
// Quellen: Turniere (fbettega/MTG_decklistcache), Fertigdecks (taw/magic-preconstructed-decks-data), Karten und Preise (Scryfall).
// Spielernamen werden bewusst nicht übernommen.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FORMATS = ['standard', 'pioneer', 'modern', 'legacy', 'vintage', 'pauper', 'commander'];
const HEAD = { 'User-Agent': 'Kartenarchiv/1.0', Accept: 'application/json' };
const get = async (u, h = {}) => { const r = await fetch(u, { headers: h }); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r; };
const key = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// ---------- Karten: je Name günstigster Druck, Farben, Legalität ----------
const bulk = (await (await get('https://api.scryfall.com/bulk-data', HEAD)).json()).data.find(b => b.type === 'default_cards');
const cards = new Map(), alias = new Map();
const lines = createInterface({ input: Readable.fromWeb((await get(bulk.jsonl_download_uri, HEAD)).body).pipe(createGunzip()), crlfDelay: Infinity });
for await (const l of lines) {
  if (!l.startsWith('{')) continue;
  const c = JSON.parse(l);
  if (['token', 'double_faced_token', 'emblem', 'art_series', 'vanguard', 'scheme', 'planar'].includes(c.layout) || c.set_type === 'memorabilia' || !c.legalities) continue;
  let e = cards.get(c.name);
  if (!e) {
    const type = (c.type_line ?? c.card_faces?.[0]?.type_line ?? '').split(' // ')[0];
    cards.set(c.name, e = { name: c.name, id: c.id, eur: null, foil: null, land: /\bLand\b/.test(type), basic: /^Basic /.test(type), ci: c.color_identity.join(''), legal: {} });
    alias.set(key(c.name), c.name); if (c.name.includes(' // ')) { const f = key(c.name.split(' // ')[0]); if (!alias.has(f)) alias.set(f, c.name); }
  }
  for (const n of [c.flavor_name, c.printed_name, c.card_faces?.[0]?.flavor_name]) if (n && c.lang === 'en' && !alias.has(key(n))) alias.set(key(n), c.name);
  for (const f of FORMATS) if (e.legal[f] !== 'legal') e.legal[f] = c.legalities[f];
  if (c.digital || c.oversized || c.border_color === 'gold') continue;
  const v = +c.prices.eur, w = +c.prices.eur_foil;
  if (v > 0 && (e.eur === null || v < e.eur)) { e.eur = v; e.id = c.id; }
  if (w > 0 && (e.foil === null || w < e.foil)) { e.foil = w; if (e.eur === null) e.id = c.id; }
}
for (const c of cards.values()) if (cards.has(c.name)) alias.set(key(c.name), c.name); // echte Namen gehen vor
if (cards.size < 20000) throw new Error('Kartendaten unvollständig');
const find = n => cards.get(n) ?? cards.get(alias.get(key(n)));

// Liste -> Map Karte:Anzahl, null bei unbekannter Karte
const resolve = list => { const m = new Map(); for (const [n, q] of list) { const c = find(n); if (!c || !(q > 0)) return null; m.set(c, (m.get(c) ?? 0) + q); } return m; };
const total = m => [...m.values()].reduce((a, b) => a + b, 0);
const legal = (maps, f) => { const sum = new Map(); for (const m of maps) for (const [c, q] of m) sum.set(c, (sum.get(c) ?? 0) + q); return [...sum].every(([c, q]) => c.legal[f] === 'legal' || c.legal[f] === 'restricted' && q === 1); };

// ---------- Turnierdecks der letzten 90 Tage ----------
const dir = mkdtempSync(join(tmpdir(), 'decks-')), git = (...a) => execFileSync('git', ['-C', dir, ...a], { maxBuffer: 1 << 28 }).toString();
let decks = [];
try {
  execFileSync('git', ['clone', '-q', '--depth', '1', '--filter=blob:none', '--no-checkout', 'https://github.com/fbettega/MTG_decklistcache', dir]);
  const paths = git('ls-tree', '-r', '-d', '--name-only', 'HEAD', 'Tournaments').split('\n').filter(p => /^Tournaments\/[^/]+\/\d{4}\/\d{2}$/.test(p));
  const months = [...new Set(paths.map(p => p.split('/').slice(2).join('/')))].sort().slice(-4);
  git('sparse-checkout', 'init', '--cone'); git('sparse-checkout', 'set', ...paths.filter(p => months.some(m => p.endsWith(m)))); git('checkout', '-q', 'HEAD');
  const walk = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.json') ? [p] : []; });
  for (const p of walk(join(dir, 'Tournaments'))) {
    let t; try { t = JSON.parse(readFileSync(p, 'utf8')); } catch { continue; }
    const f = { 'duel commander': 'commander' }[String(t.Tournament?.Formats).toLowerCase()] ?? String(t.Tournament?.Formats).toLowerCase(), date = String(t.Tournament?.Date).slice(0, 10);
    if (!FORMATS.includes(f) || !/^\d{4}-\d\d-\d\d$/.test(date)) continue;
    const url = [t.Tournament.Uri].find(u => /^https:\/\//.test(u ?? '')) ?? '';
    for (const d of t.Decks ?? []) {
      const take = l => (l ?? []).map(c => [c.CardName, c.Count]); let main = resolve(take(d.Mainboard)), side = resolve(take(d.Sideboard)), cmd = new Map();
      if (!main || !side) continue;
      if (f === 'commander') { cmd = side; side = new Map(); if (total(cmd) < 1 || total(cmd) > 2 || total(main) + total(cmd) !== 100) continue; }
      else if (total(main) < 60 || total(main) > 80 || total(side) > 15) continue;
      if (legal([main, side, cmd], f)) decks.push({ f, main, side, cmd, url, date });
    }
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
const newest = decks.reduce((m, d) => d.date > m ? d.date : m, ''), from = new Date(new Date(newest) - 90 * 864e5).toISOString().slice(0, 10);
decks = decks.filter(d => d.date >= from).sort((a, b) => a.date < b.date ? 1 : -1);
const read = decks.length;

// ---------- Ähnliche Decks bündeln ----------
const spells = d => { const m = new Map(); for (const [c, q] of d.main) if (!c.land) m.set(c, q); return m; };
const overlap = (a, b) => { let s = 0; for (const [c, q] of a.sp) s += Math.min(q, b.sp.get(c) ?? 0); return s / Math.max(a.n, b.n, 1); };
const out = []; let cluster = 0;
for (const f of FORMATS) {
  const list = decks.filter(d => d.f === f), groups = [], df = new Map();
  for (const d of list) { d.sp = spells(d); d.n = total(d.sp); for (const c of d.sp.keys()) df.set(c, (df.get(c) ?? 0) + 1); }
  for (const d of list) {
    const ck = [...d.cmd.keys()].map(c => c.name).sort().join('+');
    let best = null, bs = f === 'commander' ? 0 : .5;
    for (const g of groups) { if (f === 'commander' && g.ck !== ck) continue; const s = overlap(d, g.head); if (s >= bs) { bs = s; best = g; } }
    if (!best) groups.push(best = { ck, head: d, keep: [], n: 0, sum: new Map() });
    best.n++; for (const [c, q] of d.sp) best.sum.set(c, (best.sum.get(c) ?? 0) + q);
    if (best.keep.length < 10 && best.keep.every(k => overlap(d, k) < .9)) best.keep.push(d);
  }
  for (const g of groups) {
    cluster++;
    // Name: Karten, die für diesen Decktyp besonders typisch sind
    const sig = [...g.sum].map(([c, q]) => [c, q * Math.log(list.length / df.get(c) + .5)]).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0].name.split(' // ')[0]);
    const title = f === 'commander' ? [...g.head.cmd.keys()].map(c => c.name.split(' // ')[0]).join(' + ') : sig.join(' und ');
    for (const d of g.keep) out.push({ ...d, title, k: cluster, seen: g.n, kind: 0 });
  }
}

// ---------- Offizielle Fertigdecks ----------
const TYPES = /^(Commander Deck|Theme Deck|Intro Pack|Planeswalker Deck|Event Deck|Modern Event Deck|Challenger Deck|Pioneer Challenger Deck|Duel Deck|Starter Kit|Starter Deck|Clash Pack|Guild Kit|Game Night Deck|Brawl Deck|Advanced Deck|Welcome Deck)$/;
for (const p of await (await get('https://raw.githubusercontent.com/taw/magic-preconstructed-decks-data/master/decks_v2.json')).json()) {
  if (!TYPES.test(p.type)) continue;
  const take = l => (l ?? []).map(c => [c.name, c.count]), main = resolve(take(p.cards)), side = resolve(take(p.sideboard)), cmd = resolve(take(p.commander));
  if (!main || !side || !cmd || total(main) + total(cmd) < 40) continue;
  const f = p.type === 'Commander Deck' && total(cmd) ? 'commander' : 'free';
  out.push({ f, main, side, cmd, title: p.name, k: ++cluster, seen: 0, kind: 1, info: p.set_name, date: p.release_date, url: /^https:\/\//.test(p.source ?? '') ? p.source : '' });
}
if (!read || out.length < 500) throw new Error('Zu wenige Decks gefunden');

const idx = new Map(), dict = [], num = c => { let i = idx.get(c); if (i === undefined) { idx.set(c, i = dict.length); dict.push([c.name, Math.round((c.eur ?? c.foil ?? 0) * 100), c.basic ? 2 : c.land ? 1 : 0, c.ci, c.id]); } return i; };
const flat = m => [...m].flatMap(([c, q]) => [num(c), q]);
const d = out.map(x => [x.f, x.kind, x.title, x.info ?? '', x.date, x.url, x.k, x.seen, flat(x.main), flat(x.side), flat(x.cmd)]);
writeFileSync(new URL('../app/data/decks.json', import.meta.url), JSON.stringify({ v: 1, to: newest, read, lizenz: 'Decklisten: github.com/fbettega/MTG_decklistcache (GPL-3.0), github.com/taw/magic-preconstructed-decks-data', c: dict, d }));
const n = {}; for (const x of out) n[x.f] = (n[x.f] ?? 0) + 1;
console.log(`${read} Turnierdecks bis ${newest} gelesen, ${out.length} Listen in ${cluster} Gruppen`, n);
