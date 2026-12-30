// Findet Karten auf einem Foto: Hintergrund vom Bildrand her fluten, übrige Flächen mit Kartenform sind Karten.
const RATIO = 63 / 88;

// d = RGBA-Pixel. Liefert Rechtecke {x, y, w, h, a}: Mitte, Maße und Drehung (Bogenmaß), h ist die lange Seite.
export function findCards(d, W, H) {
  const n = W * H, seen = new Uint8Array(n), edge = [];
  for (let x = 0; x < W; x++) edge.push(x, (H - 1) * W + x);
  for (let y = 1; y < H - 1; y++) edge.push(y * W, y * W + W - 1);
  const med = k => { const v = edge.map(i => d[i * 4 + k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const bg = [med(0), med(1), med(2)];
  const far = i => Math.max(Math.abs(d[i * 4] - bg[0]), Math.abs(d[i * 4 + 1] - bg[1]), Math.abs(d[i * 4 + 2] - bg[2]));
  const step = (i, j) => Math.max(Math.abs(d[i * 4] - d[j * 4]), Math.abs(d[i * 4 + 1] - d[j * 4 + 1]), Math.abs(d[i * 4 + 2] - d[j * 4 + 2]));
  const queue = new Int32Array(n); let head = 0, tail = 0;
  for (const i of edge) if (!seen[i] && far(i) < 60) { seen[i] = 1; queue[tail++] = i; }
  const around = (i, f) => { const x = i % W; if (x) f(i - 1); if (x < W - 1) f(i + 1); if (i >= W) f(i - W); if (i < n - W) f(i + W); };
  while (head < tail) { const i = queue[head++]; around(i, j => { if (!seen[j] && (far(j) < 26 || far(j) < 70 && step(i, j) < 12)) { seen[j] = 1; queue[tail++] = j; } }); }
  const out = [];
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue;
    const rows = new Map(); let size = 0; head = tail = 0; queue[tail++] = s; seen[s] = 2;
    while (head < tail) {
      const i = queue[head++], x = i % W, y = (i - x) / W, r = rows.get(y); size++;
      if (!r) rows.set(y, [x, x]); else { if (x < r[0]) r[0] = x; if (x > r[1]) r[1] = x; }
      around(i, j => { if (!seen[j]) { seen[j] = 2; queue[tail++] = j; } });
    }
    if (size < n * .012) continue;
    const box = minRect(hull([...rows].flatMap(([y, [a, b]]) => [[a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]])));
    const q = box.w / box.h;
    if (Math.abs(q - RATIO) < .085 && size / (box.w * box.h) > .86) out.push(box);
  }
  return out.sort((a, b) => Math.abs(a.y - b.y) > a.h * .5 ? a.y - b.y : a.x - b.x);
}
function hull(p) {
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = l => { const o = []; for (const c of l) { while (o.length > 1 && (o.at(-1)[0] - o.at(-2)[0]) * (c[1] - o.at(-2)[1]) - (o.at(-1)[1] - o.at(-2)[1]) * (c[0] - o.at(-2)[0]) <= 0) o.pop(); o.push(c); } o.pop(); return o; };
  return [...half(p), ...half([...p].reverse())];
}
function minRect(h) { // kleinstes umschließendes Rechteck, höchstens 45° aus der Senkrechten gedreht oder quer liegend
  let best = null;
  for (let k = -45; k < 45; k += .5) {
    const a = k * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const [x, y] of h) { const u = x * c + y * s, v = y * c - x * s; if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v; }
    const w = x1 - x0, t = y1 - y0; if (best && best.area <= w * t) continue;
    const u = (x0 + x1) / 2, v = (y0 + y1) / 2; best = { area: w * t, x: u * c - v * s, y: u * s + v * c, w, h: t, a };
  }
  return best.w > best.h ? { x: best.x, y: best.y, w: best.h, h: best.w, a: best.a + Math.PI / 2 } : { x: best.x, y: best.y, w: best.w, h: best.h, a: best.a };
}

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.round(w), height: Math.round(h) });
export function locate(img) {
  const k = Math.min(1, 640 / Math.max(img.width, img.height)), c = canvas(img.width * k, img.height * k), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
  return findCards(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height).map(b => ({ x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k, a: b.a }));
}
// Schneidet eine Karte gerade gerichtet aus; turn dreht zusätzlich um 180°
export function cut(img, b, turn = false) {
  const w = Math.min(1000, b.w), k = w / b.w, c = canvas(w, b.h * k), x = c.getContext('2d');
  x.imageSmoothingQuality = 'high'; x.translate(c.width / 2, c.height / 2); x.rotate(-b.a + (turn ? Math.PI : 0)); x.scale(k, k); x.drawImage(img, -b.x, -b.y);
  return c;
}
export function shrink(img, max) {
  const k = Math.min(1, max / Math.max(img.width, img.height)), c = canvas(img.width * k, img.height * k), x = c.getContext('2d');
  x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height); return c;
}
