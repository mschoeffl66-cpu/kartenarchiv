// CSV im ManaBox-Format (Import und Export).
const COND = { M: 'mint', NM: 'near_mint', EX: 'excellent', GD: 'good', LP: 'light_played', PL: 'played', PO: 'poor' };
const COND_IN = Object.fromEntries(Object.entries(COND).map(([a, b]) => [b, a]));
const FIN = { nonfoil: 'normal', foil: 'foil', etched: 'etched' };
const HEAD = ['Name', 'Set code', 'Set name', 'Collector number', 'Foil', 'Rarity', 'Quantity', 'Scryfall ID', 'Purchase price', 'Condition', 'Language', 'Purchase price currency', 'Market price EUR', 'Binder Name'];
const q = v => { v = String(v ?? ''); if (/^[=+@\t]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };

export function toCSV(cards, price) {
  return [HEAD, ...cards.map(c => [c.name, c.set.toUpperCase(), c.setName, c.nr, FIN[c.finish], c.rarity, c.qty, c.id, c.buy ?? '', COND[c.cond], c.lang, 'EUR', price(c) ?? '', c.folder ?? ''])]
    .map(r => r.map(q).join(',')).join('\r\n');
}
export function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0], sep = (first.match(/;/g) ?? []).length > (first.match(/,/g) ?? []).length ? ';' : ',';
  const rows = [[]]; let f = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else inQ = false; } else f += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === sep) { rows.at(-1).push(f); f = ''; }
    else if (ch === '\n') { rows.at(-1).push(f); f = ''; rows.push([]); }
    else if (ch !== '\r') f += ch;
  }
  rows.at(-1).push(f);
  const head = rows.shift().map(h => h.trim().toLowerCase());
  return rows.filter(r => r.some(Boolean)).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
export function fromRow(r) {
  const n = v => { const x = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(x) ? x : null; };
  const eur = (r['purchase price currency'] || 'EUR').toUpperCase() === 'EUR';
  return {
    id: r['scryfall id'] || null, set: (r['set code'] ?? '').toLowerCase(), nr: r['collector number'] ?? '', name: r.name ?? '',
    finish: r.foil === 'foil' ? 'foil' : r.foil === 'etched' ? 'etched' : 'nonfoil', qty: Math.max(1, Math.round(n(r.quantity) ?? 1)),
    cond: COND_IN[r.condition] ?? 'NM', lang: r.language || 'en', buy: eur ? n(r['purchase price']) : null, folder: r['binder name'] ?? '',
  };
}
