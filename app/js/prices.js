// Preisquelle 1: data/cardmarket.json (tägliche offizielle Preisliste, siehe tools/cardmarket.mjs)
// Preisquelle 2: EUR-Preise aus Scryfall (ebenfalls täglich).
let guide = null;
export async function loadGuide() {
  try { const r = await fetch('data/cardmarket.json'); if (r.ok) guide = await r.json();
    if (guide && Date.now() - new Date(guide.date) > 3 * 864e5) guide = null; // veraltet: Scryfall ist aktueller
  } catch { /* optional */ }
  return guide?.date ?? null;
}
export const guideDate = () => guide?.date ?? null;
const num = v => v == null || v === '' || !(+v > 0) ? null : +v;
// Reihenfolge je Produkt: [Trend, ab, Ø30, FoilTrend, FoilAb, FoilØ30]
export function details(c, finish = c.finish) {
  // Etched hat in der Liste keine eigene Spalte: lieber kein Preis als ein falscher
  const g = finish === 'etched' && c.finishes?.length > 1 ? null : guide?.p[c.cmId], o = finish === 'nonfoil' ? 0 : 3;
  if (g) return { trend: num(g[o]), low: num(g[o + 1]), avg30: num(g[o + 2]), src: 'Cardmarket', at: guide.date };
  const v = num(finish === 'foil' ? c.eurFoil : finish === 'etched' ? null : c.eur);
  return { trend: v, low: null, avg30: null, src: 'Cardmarket über Scryfall', at: c.priceAt ? new Date(c.priceAt).toISOString().slice(0, 10) : null };
}
export const price = c => details(c).trend;
