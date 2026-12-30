// Ordnet fehlerhaften OCR-Text dem richtigen Kartennamen zu (offline, ohne API).
export const norm = s => s.toLowerCase().replace(/ß/g, 'ss').replace(/æ/g, 'ae').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/['’`´]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function similarity(a, b) {
  if (a === b) return 1;
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

const grams = s => { const p = ` ${s} `, out = new Set(); for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3)); return out; };

// Rechts neben dem Namen stehen Manasymbole, die OCR als Buchstabenmüll liest.
// Darum werden auch Teilstücke der Zeile geprüft, mit Abzug für weggelassenen Text.
export function variants(line) {
  const w = norm(line).split(' ').filter(Boolean).slice(0, 12), out = [];
  const total = w.join('').length || 1;
  for (let s = 0; s < Math.min(3, w.length); s++) for (let e = w.length; e > s; e--) {
    const text = w.slice(s, e).join(' ');
    const dropped = total - w.slice(s, e).join('').length;
    if (text.length > 2) out.push({ text, penalty: 0.25 * dropped / total });
  }
  return out;
}
export const bestSimilarity = (line, name) => {
  const targets = [name, ...name.split(' // ')].map(norm);
  return Math.max(0, ...variants(line).flatMap(v => targets.map(t => similarity(v.text, t) - v.penalty)));
};

export class NameIndex {
  constructor(names) {
    this.items = []; this.map = new Map();
    for (const name of names) {
      const faces = name.includes(' // ') ? [name, name.split(' // ')[0]] : [name];
      for (const f of faces) {
        const n = norm(f), id = this.items.length;
        if (!n) continue;
        const g = grams(n);
        this.items.push({ name, n, g: g.size });
        for (const t of g) { let l = this.map.get(t); if (!l) this.map.set(t, l = []); l.push(id); }
      }
    }
  }
  candidates(text, k = 12) {
    const q = grams(text), hits = new Map();
    for (const t of q) for (const id of this.map.get(t) ?? []) hits.set(id, (hits.get(id) ?? 0) + 1);
    return [...hits].map(([id, c]) => [id, 2 * c / (q.size + this.items[id].g)]).sort((a, b) => b[1] - a[1]).slice(0, k).map(x => this.items[x[0]]);
  }
  match(lines) {
    let best = { name: null, score: 0 };
    for (const line of lines) for (const v of variants(line)) for (const c of this.candidates(v.text)) {
      const score = similarity(v.text, c.n) - v.penalty;
      if (score > best.score) best = { name: c.name, score, line };
    }
    return best;
  }
  suggest(text, k = 8) {
    const q = norm(text); if (q.length < 2) return [];
    const seen = new Set(), out = [];
    const add = i => { if (!seen.has(i.name)) { seen.add(i.name); out.push(i.name); } };
    for (const i of this.items) if (i.n.startsWith(q)) { add(i); if (out.length >= k) return out; }
    for (const i of this.items) if (i.n.includes(' ' + q)) { add(i); if (out.length >= k) return out; }
    if (out.length < 3) this.candidates(q, k).forEach(add);
    return out.slice(0, k);
  }
}

// Fußzeile lesen: "143/351 U / C16 • EN" oder "R 0143 / BLB • DE".
const LANGS = { EN: 'en', DE: 'de', FR: 'fr', IT: 'it', ES: 'es', SP: 'es', PT: 'pt', JP: 'ja', JA: 'ja' };
const conf = s => s.toUpperCase().replace(/[OQ]/g, '0').replace(/[IL|]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2').replace(/G/g, '6');
export function parseFooter(text, setCodes) {
  const out = { number: null, total: null, set: null, lang: null };
  const byConf = new Map(); for (const c of setCodes) { const k = conf(c); byConf.set(k, byConf.has(k) ? null : c); }
  const known = t => setCodes.has(t.toLowerCase()) ? t.toLowerCase() : byConf.get(conf(t)) ?? null;
  const frac = text.match(/(?<![\d])(\d{1,4})\s?\/\s?(\d{2,4})(?!\d)/);
  if (frac) { out.number = String(+frac[1]); out.total = +frac[2]; }
  for (const m of text.matchAll(/([A-Z0-9]{3,5})[^A-Za-z0-9\n]{1,5}(EN|DE|FR|IT|ES|SP|PT|JP|JA)(?![a-z])/g)) {
    const s = known(m[1]); if (s) { out.set = s; out.lang = LANGS[m[2]]; break; }
  }
  if (!out.number) {
    const m = text.match(/(?:^|\s)[CURMLTS]\s+(\d{3,4})(?!\d)/m) ?? text.match(/(?<!\d)(\d{3,4})(?!\d)\s+[CURMLTS](?:\s|$)/m) ?? text.match(/(?:^|\s)(0\d{2,3})(?!\d)/m);
    if (m) out.number = String(+m[1]);
  }
  return out;
}

// Wählt zur Fußzeile die passende Edition. exact nur, wenn Set (oder Nummer samt Setgröße) die Karte eindeutig belegt.
export function pickPrint(prints, f, sizeOf) {
  const nr = s => String(s).replace(/^0+/, '').toLowerCase(), n = f.number && nr(f.number);
  const set = f.set ? prints.filter(c => c.set === f.set) : [];
  if (set.length) {
    const same = n ? set.filter(c => nr(c.collector_number) === n) : [];
    if (same.length === 1) return { card: same[0], exact: true };
    if (set.length === 1) return { card: set[0], exact: true };
    const tail = n ? set.filter(c => nr(c.collector_number).endsWith(n) || n.endsWith(nr(c.collector_number))) : []; // eine Ziffer verloren oder zu viel
    return { card: tail[0] ?? set[0], exact: false };
  }
  if (f.set || !n) return { card: null, exact: false };
  const same = prints.filter(c => nr(c.collector_number) === n), sized = f.total ? same.filter(c => sizeOf(c.set) === f.total) : [];
  if (sized.length) return { card: sized[0], exact: sized.length === 1 };
  return { card: f.total ? null : same[0] ?? null, exact: false };
}
