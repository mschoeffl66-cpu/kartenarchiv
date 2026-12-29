// Lädt die öffentliche Cardmarket-Preisliste (Magic = Spiel 1) und verkleinert sie für die App.
// Aufruf: node tools/cardmarket.mjs [lokale-datei.json]
import { readFile, writeFile } from 'node:fs/promises';
const URL_ = 'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_1.json';
let raw;
if (process.argv[2]) raw = JSON.parse(await readFile(process.argv[2], 'utf8'));
else { const r = await fetch(URL_); if (!r.ok) throw new Error(`Cardmarket-Download: HTTP ${r.status}`); raw = await r.json(); }
if (!Array.isArray(raw.priceGuides) || !raw.priceGuides.length) throw new Error('Unerwartetes Format der Preisliste');
const p = {};
for (const g of raw.priceGuides) {
  const v = [g.trend, g.low, g.avg30, g['trend-foil'], g['low-foil'], g['avg30-foil']].map(x => x || 0);
  if (v.some(Boolean)) p[g.idProduct] = v;
}
await writeFile(new URL('../app/data/cardmarket.json', import.meta.url), JSON.stringify({ date: String(raw.createdAt ?? new Date().toISOString()).slice(0, 10), p }));
console.log(`${Object.keys(p).length} Produkte geschrieben`);
