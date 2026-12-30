// Schneidet Titel- und Fußzeile aus dem Kartenrahmen und liest sie mit Tesseract.
import T from '../vendor/tesseract.esm.min.js';
const base = new URL('../vendor/', import.meta.url).href;
let wp;
export const worker = () => wp ??= T.createWorker(['eng', 'deu'], 1, {
  workerPath: base + 'worker.min.js', corePath: base.slice(0, -1), langPath: base + 'lang', workerBlobURL: false,
}).catch(e => { wp = null; throw e; });

export const CARD = 63 / 88;
const REG = {
  title: { x: .045, y: .025, w: .80, h: .095, H: 110 },
  left: { x: .02, y: .915, w: .46, h: .075, H: 170 },
  foot: { x: .03, y: .90, w: .94, h: .085, H: 190 },
};
// rect = Kartenrahmen in Pixeln der Quelle
export function crop(src, rect, name) {
  const g = REG[name], c = document.createElement('canvas');
  c.height = g.H; c.width = Math.round(g.H * (g.w * rect.w) / (g.h * rect.h));
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, rect.x + g.x * rect.w, rect.y + g.y * rect.h, g.w * rect.w, g.h * rect.h, 0, 0, c.width, c.height);
  const im = x.getImageData(0, 0, c.width, c.height), d = im.data, hist = new Uint32Array(256), n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { const v = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; d[i] = v; hist[v]++; }
  const pct = p => { let s = 0; for (let v = 0; v < 256; v++) if ((s += hist[v]) >= n * p) return v; return 255; };
  const lo = pct(.02), hi = Math.max(pct(.98), lo + 25), inv = name !== 'title' && pct(.5) < 110;
  for (let i = 0; i < d.length; i += 4) {
    let v = Math.max(0, Math.min(255, (d[i] - lo) * 255 / (hi - lo))); if (inv) v = 255 - v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  x.putImageData(im, 0, 0);
  return c;
}
export async function read(src, rect, name) {
  const w = await worker();
  await w.setParameters({ tessedit_pageseg_mode: '6' });
  const { data } = await w.recognize(crop(src, rect, name));
  return data.text;
}
// Notlösung für Fotos ohne erkennbaren Kartenrand: ganzes Bild lesen
export async function readAll(canvas) {
  const w = await worker();
  await w.setParameters({ tessedit_pageseg_mode: '11' });
  return (await w.recognize(canvas)).data.text;
}
export const titleLines = t => t.split('\n').map(s => s.trim()).filter(s => (s.match(/\p{L}/gu) ?? []).length >= 3);
export function centerRect(w, h, fill = 1) {
  const cw = Math.min(w, h * CARD) * fill, ch = cw / CARD;
  return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch };
}
