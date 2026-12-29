// Vergleicht die eigene Sammlung mit veröffentlichten Decklisten (reine Rechenlogik).
// Datenformat siehe tools/decks.mjs: c = [Name, Preis in Cent, 0|1 Land|2 Standardland, Farben, Druck-ID], d = Decks
export function rank(data, owned, { format = '', kind = '', colors = [], budget = Infinity, sort = 'have' } = {}) {
  const have = data.c.map(c => c[2] === 2 ? Infinity : owned.get(c[0]) ?? 0), col = new Set(colors), best = new Map();
  let checked = 0;
  for (const d of data.d) {
    if (format && d[0] !== format || kind !== '' && d[1] !== +kind) continue;
    checked++;
    let own = 0, need = 0, cost = 0, ok = true;
    for (const part of [d[8], d[10]]) for (let i = 0; i < part.length; i += 2) {
      const c = data.c[part[i]], q = part[i + 1];
      if (col.size && [...c[3]].some(x => !col.has(x))) { ok = false; break; }
      if (c[2] === 2) continue; // Standardländer gelten als vorhanden
      const h = Math.min(q, have[part[i]]); own += h; need += q; cost += (q - h) * c[1];
    }
    if (!ok || !need || cost / 100 > budget) continue;
    const r = { d, own, need, cost: cost / 100, share: own / need }, b = best.get(d[6]);
    if (!b || better(r, b, sort) < 0) best.set(d[6], r); // je Decktyp nur die passendste Variante
  }
  return { checked, list: [...best.values()].filter(r => r.own).sort((a, b) => better(a, b, sort)) };
}
const better = (a, b, sort) => sort === 'cost' ? a.cost - b.cost || b.share - a.share : b.share - a.share || a.cost - b.cost;

export function details(data, d, owned) {
  const left = new Map(owned), out = [];
  for (const [board, part] of [['commander', d[10]], ['main', d[8]], ['side', d[9]]]) for (let i = 0; i < part.length; i += 2) {
    const [name, cent, t, , id] = data.c[part[i]], qty = part[i + 1], h = t === 2 ? qty : Math.min(qty, left.get(name) ?? 0);
    left.set(name, (left.get(name) ?? 0) - h); out.push({ name, id, qty, board, have: h, miss: qty - h, price: cent / 100, basic: t === 2 });
  }
  return out;
}
export const colorsOf = (data, d) => { const s = new Set(); for (const p of [d[10].length ? d[10] : d[8]]) for (let i = 0; i < p.length; i += 2) for (const c of data.c[p[i]][3]) s.add(c); return ['W', 'U', 'B', 'R', 'G'].filter(c => s.has(c)); };
