import * as db from './db.js';
import * as sf from './scryfall.js';
import * as ocr from './ocr.js';
import * as photo from './photo.js';
import { NameIndex, norm, bestSimilarity, parseFooter, pickPrint } from './match.js';
import { toCSV, parseCSV, fromRow } from './csv.js';
import * as decks from './decks.js';
import * as builder from './builder.js';
import * as cloud from './cloud.js';
import { $, esc, eur, many, opts, toast, pips, frameOf, rar, pic, ask, sheet } from './ui.js';
import { toItem, priceFields, metaFields } from './model.js';
import { loadGuide, guideDate, details, price } from './prices.js';

const LANG = { de: 'Deutsch', en: 'Englisch', fr: 'Französisch', it: 'Italienisch', es: 'Spanisch', pt: 'Portugiesisch', ja: 'Japanisch' };
const COND = { M: 'Mint', NM: 'Near Mint', EX: 'Excellent', GD: 'Good', LP: 'Light Played', PL: 'Played', PO: 'Poor' };
const FIN = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched Foil' };
const today = () => new Date().toLocaleDateString('sv');

let cards = [], index = null, sets = [], setCodes = new Set(), shown = 60;

const status = s => { if ($('status').textContent !== s) $('status').textContent = s; };

// ---------- Stammdaten ----------
let loading;
const base = () => loading ??= Promise.all([sf.cardNames(), sf.sets()]).then(([n, s]) => {
  index = new NameIndex(n); sets = s; setCodes = new Set(s.map(x => x.code));
}).catch(e => { loading = null; throw e; });

// ---------- Erkennung ----------
const bestPrint = list => list.find(c => c.prices.eur) ?? list.find(c => c.prices.eur_foil) ?? list[0];
const sizeOf = code => sets.find(s => s.code === code)?.size;

async function foreign(line) {
  const raw = line.replace(/[^\p{L}\s-]/gu, ' ').split(/\s+/).filter(w => w.length > 3).slice(0, 4);
  if (!raw.length) return null;
  // Ein falsch gelesener Buchstabe lässt die ganze Suche scheitern: danach mit Wortteilen versuchen
  const long = [...raw].sort((a, b) => b.length - a.length)[0], half = Math.max(4, Math.ceil(long.length / 2));
  let found = [];
  for (const words of [raw, [long.slice(0, half)], [long.slice(-half)]]) if ((found = await sf.byForeignName(words, 'de')).length) break;
  return found.map(c => ({ c, s: bestSimilarity(line, sf.printedName(c) ?? '') })).sort((a, b) => b.s - a.s)[0] ?? null;
}

// Liefert {card, prints, lang, exact} oder null. deep = auch langsame Online-Suche nach deutschem Namen
async function identify(src, rect, deep) {
  await base();
  const lines = ocr.titleLines(await ocr.read(src, rect, 'title'));
  if (!lines.length && !deep) return null;
  const len = l => { const w = norm(l).split(' '); return w.join('').length / w.length; };
  lines.sort((a, b) => len(b) - len(a)); // Bildrauschen besteht aus kurzen Silben, echte Namen zuerst
  const m = index.match(lines);
  const sure = m.name && m.score >= (norm(m.name).length < 6 ? .9 : .78);
  let f = parseFooter(await ocr.read(src, rect, 'left'), setCodes);
  if (!f.number) f = parseFooter(await ocr.read(src, rect, 'foot'), setCodes);

  if (f.set && f.number) { // Set + Nummer ist eindeutig und sprachunabhängig; der Titel dient als Gegenprobe
    const card = await sf.bySetNumber(f.set, f.number);
    if (card) {
      if (sure && m.name === card.name || lines.some(l => bestSimilarity(l, card.name) >= .6)) return { card, lang: f.lang ?? 'en', exact: true };
      if (f.lang && f.lang !== 'en') {
        const loc = await sf.inLanguage(f.set, f.number, f.lang), pn = loc && sf.printedName(loc);
        if (pn && lines.some(l => bestSimilarity(l, pn) >= .6)) return { card, lang: f.lang, exact: true };
      }
    }
  }
  let prints = null, lang = f.lang ?? 'en', local = null;
  if (sure) prints = await sf.printsByName(m.name);
  else if (deep) for (const l of lines.slice(0, 2)) {
    const r = await foreign(l).catch(e => { if (e instanceof sf.OfflineError) throw e; return null; });
    if (r && r.s >= .72) { prints = await sf.printsOf(r.c); lang = 'de'; local = prints.find(c => c.set === r.c.set && c.collector_number === r.c.collector_number); break; }
  }
  if (!prints?.length) return { guess: m.score > .5 ? m.name : null, text: lines[0] ?? '' };
  const hit = pickPrint(prints, f, sizeOf);
  return { card: hit.card ?? local ?? bestPrint(prints), prints, lang, exact: hit.exact };
}

// ---------- Kamera ----------
let stream, live = false, busy = false, last = null, seen = null, misses = 0;
function frameRect() { // Rahmen auf dem Bildschirm -> Pixel im Videobild (object-fit: cover)
  const v = $('video'), a = v.getBoundingClientRect(), b = $('frame').getBoundingClientRect();
  const k = Math.max(a.width / v.videoWidth, a.height / v.videoHeight);
  return { x: (b.x - a.x - (a.width - v.videoWidth * k) / 2) / k, y: (b.y - a.y - (a.height - v.videoHeight * k) / 2) / k, w: b.width / k, h: b.height / k };
}
function still() {
  const v = $('video'), c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0); return c;
}
async function startCam() {
  if (!navigator.mediaDevices?.getUserMedia) return status('Kamera braucht HTTPS. Nutze „Fotos wählen“.');
  try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch { /* nur neuere iOS-Versionen */ } // Ton anderer Apps möglichst weiterlaufen lassen
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
  } catch (e) { return status(e.name === 'NotAllowedError' ? 'Kamerazugriff wurde abgelehnt. Erlaube ihn in den Browser-Einstellungen.' : 'Keine Kamera gefunden. Nutze „Fotos wählen“.'); }
  $('video').srcObject = stream; await $('video').play();
  const tr = stream.getVideoTracks()[0], cap = tr.getCapabilities?.() ?? {};
  if (cap.focusMode?.includes('continuous')) tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  $('torch').hidden = !cap.torch; $('start').hidden = true; $('snap').disabled = false; live = true; loop();
}
function stopCam() {
  live = false; stream?.getTracks().forEach(t => t.stop()); stream = null; $('video').srcObject = null;
  $('start').hidden = false; $('snap').disabled = true; $('torch').hidden = true; $('torch').ariaPressed = 'false'; status('');
}
const pause = ms => new Promise(r => setTimeout(r, ms));
let looping = false;
async function loop() {
  if (looping) return; looping = true;
  status('Texterkennung wird geladen …');
  while (live) {
    if ($('sheet').open || busy || document.hidden) { await pause(300); continue; }
    busy = true;
    try {
      const deep = last || misses % 3 === 2; // deutsche Titel ohne lesbare Fußzeile: gelegentlich online suchen
      const r = await identify(still(), frameRect(), deep);
      if (!live) break;
      if (r?.card) {
        const id = r.card.id; misses = 0;
        if (id === seen) status(`${r.card.name} ist erfasst. Nächste Karte einlegen.`);
        else if (r.exact || last === id) { seen = id; last = null; await found(r); }
        else { last = id; status(`${r.card.name}? Ruhig halten …`); }
      } else {
        misses++; last = null; if (misses > 1) seen = null;
        status(r?.guess ? `Vielleicht ${r.guess}? Näher ran und ruhig halten.` : 'Karte in den Rahmen legen');
      }
    } catch (e) { status(e instanceof sf.OfflineError ? e.message : 'Lesen fehlgeschlagen. Neuer Versuch …'); console.error(e); await pause(3000); }
    busy = false; await pause(150);
  }
  busy = false; looping = false; if (live) loop();
}
async function readOnce(src, rect) {
  if (busy) for (let i = 0; busy && i < 40; i++) await pause(150);
  busy = true; status('Karte wird gelesen …');
  try {
    const r = await identify(src, rect, true);
    if (r?.card) { status(''); seen = r.card.id; await found(r); }
    else { status('Nicht sicher erkannt. Wähle unten einen Vorschlag oder tippe den Namen.'); $('q').value = r?.guess ?? r?.text ?? ''; suggest(); }
  } catch (e) { status(e.message); console.error(e); }
  busy = false;
}
async function found(r) {
  navigator.vibrate?.(60); $('frame').classList.add('hit'); setTimeout(() => $('frame').classList.remove('hit'), 900);
  if ($('serial').checked) { await stackAdd(r); status(`${r.card.name} liegt im Stapel. Nächste Karte einlegen.`); }
  else openAdd(r);
}

// ---------- Fotos einlesen ----------
const whole = c => ({ x: 0, y: 0, w: c.width, h: c.height });
// Eine freigestellte Karte lesen, notfalls auf dem Kopf stehend und mit deutscher Namenssuche
async function readCard(img, box) {
  const up = photo.cut(img, box); let r = await identify(up, whole(up), false); if (r?.card) return r;
  const down = photo.cut(img, box, true), t = await identify(down, whole(down), false); if (t?.card) return t;
  const deep = await identify(up, whole(up), true); return deep?.card ? deep : { guess: deep?.guess ?? r?.guess ?? t?.guess, img: up };
}
async function readPhoto(img) { // Liefert je gefundener Karte ein Ergebnis
  const boxes = photo.locate(img), out = [];
  for (const b of boxes) out.push(await readCard(img, b));
  if (boxes.length) return out;
  let guess = null;
  for (const fill of [1, .88]) { const r = await identify(img, ocr.centerRect(img.width, img.height, fill), false); if (r?.card) return [r]; guess ??= r?.guess; }
  await base();
  const text = await ocr.readAll(photo.shrink(img, 2000)), m = index.match(ocr.titleLines(text).slice(0, 25));
  if (m.name && norm(m.name).length > 5 && m.score >= .86) {
    const prints = await sf.printsByName(m.name), f = parseFooter(text, setCodes), hit = pickPrint(prints, f, sizeOf);
    if (prints.length) return [{ card: hit.card ?? bestPrint(prints), prints, lang: f.lang ?? 'en', exact: hit.exact }];
  }
  const r = await identify(img, ocr.centerRect(img.width, img.height), true);
  return [r?.card ? r : { guess: guess ?? r?.guess ?? m.name, img }];
}
let job = null, fails = [], rest = [], fix = null;
const thumb = img => photo.shrink(img, 240).toDataURL('image/jpeg', .7);
function drawJob() {
  $('job').hidden = !job; if (!job) return;
  $('jobtext').textContent = `Foto ${Math.min(job.at + 1, job.n)} von ${job.n}, ${many(job.ok, 'Karte', 'Karten')} erkannt${job.note ? `. ${job.note}` : ''}`;
  $('jobbar').style.width = `${job.at / job.n * 100}%`;
}
function drawFails() {
  $('fails').hidden = !fails.length && !rest.length; $('fretry').hidden = !rest.length;
  $('ftext').textContent = [fails.length && `${fails.length} nicht erkannt`, rest.length && `${many(rest.length, 'Foto', 'Fotos')} noch offen`].filter(Boolean).join(', ');
  $('flist').innerHTML = fails.map((x, i) => `<button data-i="${i}" aria-pressed="${fix === x}"><img src="${x.src}" alt="Foto ${i + 1}"><span>${esc(x.guess ? x.guess + '?' : 'Name?')}</span></button>`).join('');
}
async function readPhotos(files) {
  if (job) return toast('Es werden schon Fotos eingelesen.');
  if (stream) stopCam(); // Kamera frei, damit Videos im kleinen Fenster weiterlaufen können
  job = { at: 0, n: files.length, ok: 0, note: 'Texterkennung wird geladen', stop: false }; rest = []; drawJob(); drawFails();
  for (let i = 0; busy && i < 60; i++) await pause(150);
  busy = true; let lock = null, tries = 0; try { lock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  while (job.at < files.length && !job.stop) {
    let img = null;
    try {
      img = await createImageBitmap(files[job.at]);
      const got = await readPhoto(img); // erst vollständig lesen, dann ablegen: ein neuer Versuch zählt nichts doppelt
      for (const r of got) { if (r.card) { await stackAdd(r); job.ok++; } else fails.push({ src: thumb(r.img), guess: r.guess }); }
      job.at++; tries = 0; job.note = '';
    } catch (e) {
      console.error(e);
      if (e instanceof sf.OfflineError) { if (++tries > 3) { toast(e.message); break; } job.note = 'Warte auf Scryfall'; drawJob(); for (let i = 0; i < 20 * tries && !job.stop; i++) await pause(1000); }
      else { fails.push({ src: img ? thumb(img) : '', guess: null }); job.at++; }
    } finally { img?.close(); }
    drawJob(); drawFails();
  }
  rest = files.slice(job.at); const ok = job.ok, bad = fails.length; job = null; busy = false; lock?.release().catch(() => {});
  drawJob(); drawFails(); toast(`${many(ok, 'Karte', 'Karten')} im Stapel${bad ? `, ${bad} nicht erkannt` : ''}`);
}

// ---------- Stapel (Serienscan) ----------
// Gescannte Karten warten hier, bis sie gemeinsam übernommen werden. Bleibt nach einem Neustart erhalten.
let stack = [];
const sameEntry = (a, b) => a.card.id === b.card.id && ['finish', 'lang', 'cond', 'folder', 'buy'].every(k => (a[k] ?? '') === (b[k] ?? ''));
const saveStack = () => { renderStack(); return db.set('stack', stack); };
function stackPut(e) {
  const old = stack.find(x => sameEntry(x, e));
  if (old) { old.qty += e.qty; old.check &&= e.check; stack = [old, ...stack.filter(x => x !== old)]; } else stack.unshift(e);
}
function stackAdd(r) {
  const finish = r.card.finishes.includes('nonfoil') ? 'nonfoil' : r.card.finishes[0];
  stackPut({ uid: crypto.randomUUID(), card: r.card, finish, lang: r.lang ?? 'en', cond: 'NM', qty: 1, buy: null, folder: '', check: !r.exact });
  return saveStack();
}
const stackItem = e => toItem(e.card, { finish: e.finish, lang: e.lang, cond: e.cond, qty: e.qty, buy: e.buy, folder: e.folder });
function renderStack() {
  const n = stack.reduce((s, e) => s + e.qty, 0), open = stack.filter(e => e.check).length;
  $('stack').hidden = !n; if (!n) return;
  $('sn').textContent = `${n} ${n === 1 ? 'Karte' : 'Karten'} im Stapel`;
  $('sv').textContent = eur(stack.reduce((s, e) => s + (price(stackItem(e)) ?? 0) * e.qty, 0));
  $('scheck').textContent = open ? `Bei ${open} ${open === 1 ? 'Eintrag' : 'Einträgen'} ist die Edition unsicher. Zum Ändern antippen.` : '';
  $('slist').innerHTML = stack.map(e => {
    const i = stackItem(e);
    return `<li><button class="row" data-uid="${e.uid}">${pic(i.thumb)}<span><b>${esc(i.name)}</b><small>${esc(i.set.toUpperCase())} ${esc(i.nr)} · ${esc(i.lang.toUpperCase())}${i.finish !== 'nonfoil' ? ' · ' + esc(FIN[i.finish]) : ''}</small>${e.check ? '<small class="warn">Edition prüfen</small>' : ''}</span><span class="r">${eur(price(i))}</span></button><span class="qty"><button data-uid="${e.uid}" data-d="-1" aria-label="${esc(i.name)}: eine weniger">−</button>${e.qty}<button data-uid="${e.uid}" data-d="1" aria-label="${esc(i.name)}: eine mehr">+</button></span></li>`;
  }).join('');
}
async function stackCommit() {
  if (!stack.length) return;
  const batch = stack, folder = canon($('sfolder').value), before = new Map(cards.map(c => [c.key, { ...c }]));
  stack = []; renderStack(); // sofort leeren, damit ein Doppeltipp nichts doppelt übernimmt
  const touched = new Set(batch.map(e => merge({ ...stackItem(e), folder: e.folder || folder })));
  const restore = () => { cards = [...before.values()]; stack = [...batch, ...stack]; };
  try { await db.putCards([...touched]); } catch (e) { restore(); renderStack(); changed(); return toast('Speichern fehlgeschlagen. Der Stapel ist noch da.'); }
  await saveStack(); $('sfolder').value = ''; navigator.storage?.persist?.(); changed();
  const n = batch.reduce((s, e) => s + e.qty, 0), keys = [...touched].map(c => c.key);
  toast(`${n} ${n === 1 ? 'Karte' : 'Karten'} zur Sammlung hinzugefügt`, 'Rückgängig', async () => {
    for (const k of keys) { cards = cards.filter(c => c.key !== k); if (before.has(k)) { cards.push(before.get(k)); await db.putCards([before.get(k)]); } else await db.delCard(k); }
    stack = [...batch, ...stack]; $('sfolder').value = folder; await saveStack(); changed();
  });
}
function stackEdit(e) {
  openAdd({ card: e.card, lang: e.lang, exact: !e.check }, {
    label: 'Übernehmen', drop: 'Entfernen', keep: { finish: e.finish, lang: e.lang, cond: e.cond, qty: e.qty, buy: e.buy, folder: e.folder },
    save: (card, o) => { stack = stack.filter(x => x !== e); stackPut({ ...e, ...o, card, check: false }); return saveStack(); },
    remove: () => { stack = stack.filter(x => x !== e); return saveStack(); },
  });
}

// ---------- Sammlung ----------
const fkey = f => (f ?? '').trim().toLowerCase();
const keyOf = i => [i.id, i.finish, i.lang, i.cond, fkey(i.folder)].join('|');
function merge(item) { // gleiche Karte, Ausführung, Sprache, Zustand, Ordner -> Anzahl erhöhen
  item.key = keyOf(item);
  const old = cards.find(c => c.key === item.key);
  if (!old) { const n = { ...item, added: item.added ?? Date.now() }; cards.push(n); return n; }
  if (item.buy != null) old.buy = old.buy == null ? item.buy : Math.round((old.buy * old.qty + item.buy * item.qty) / (old.qty + item.qty) * 100) / 100;
  old.qty += item.qty; Object.assign(old, { eur: item.eur, eurFoil: item.eurFoil, priceAt: item.priceAt });
  return old;
}
async function add(card, o) {
  const it = toItem(card, o), before = cards.find(c => c.key === keyOf(it)), snap = before && { ...before };
  const saved = merge(it); await db.putCards([saved]); navigator.storage?.persist?.(); changed();
  return async () => {
    cards = cards.filter(c => c.key !== saved.key);
    if (snap) { cards.push(snap); await db.putCards([snap]); } else await db.delCard(saved.key);
    seen = null; changed();
  };
}
const worth = c => (price(c) ?? 0) * c.qty;
const total = () => cards.reduce((s, c) => s + worth(c), 0);
async function changed() {
  renderList(); renderMore(); decks.render();
  const h = await db.get('history') ?? []; const d = today(), v = Math.round(total() * 100) / 100;
  if (h.at(-1)?.d === d) h.at(-1).v = v; else if (cards.length) h.push({ d, v });
  await db.set('history', h.slice(-730)); renderHistory(h);
}

// ---------- Dialog ----------
const priceBox = i => {
  const p = details(i);
  return `<div class="price">${eur(p.trend)}</div><p class="sub">${p.trend == null ? 'Kein Preis für diese Ausführung' : `Marktpreis · ${esc(p.src)}`}</p>` +
    (p.low != null ? `<p class="sub">ab ${eur(p.low)}<br>30-Tage-Schnitt ${eur(p.avg30)}</p>` : '');
};
const cmLink = i => { const u = i.cmUrl?.startsWith('https://') ? i.cmUrl.replace('cardmarket.com/en/', 'cardmarket.com/de/') : `https://www.cardmarket.com/de/Magic/Products/Search?searchString=${encodeURIComponent(i.name)}`; return `<a href="${esc(u)}" target="_blank" rel="noopener">Auf Cardmarket ansehen</a>`; };
const fields = i => `
  <label>Ausführung<select name="finish">${opts(Object.fromEntries((i.finishes ?? ['nonfoil']).map(f => [f, FIN[f] ?? f])), i.finish)}</select></label>
  <label>Zustand<select name="cond">${opts(COND, i.cond)}</select></label>
  <label>Sprache<select name="lang">${opts(LANG[i.lang] ? LANG : { ...LANG, [i.lang]: i.lang }, i.lang)}</select></label>
  <label>Anzahl<input name="qty" type="number" min="1" max="999" value="${i.qty}" inputmode="numeric" required></label>
  <label>Kaufpreis je Karte (€)<input name="buy" type="number" min="0" step="0.01" value="${i.buy ?? ''}" inputmode="decimal"></label>
  <label>Ordner<input name="folder" type="text" maxlength="60" value="${esc(i.folder)}" list="folders"></label>
  <datalist id="folders">${allFolders().map(f => `<option value="${esc(f)}">`).join('')}</datalist>`;
const readForm = f => ({ finish: f.finish.value, cond: f.cond.value, lang: f.lang.value, qty: Math.max(1, Math.round(+f.qty.value || 1)), buy: f.buy.value === '' ? null : +f.buy.value, folder: canon(f.folder.value) });

async function openAdd(r, mode) { // mode: Bearbeiten eines Stapel-Eintrags
  const s = $('sheet'); let card = r.card, prints = r.prints ?? [r.card], check = !r.exact;
  let keep = mode?.keep ?? { finish: '', lang: r.lang ?? 'en', cond: 'NM', qty: 1, buy: null, folder: await db.get('folder') ?? '' };
  const draw = () => {
    if (!card.finishes.includes(keep.finish)) keep.finish = card.finishes[0];
    const i = toItem(card, keep);
    s.innerHTML = `<div class="card">${pic(i.img, '', false)}<div><h2>${esc(i.name)}</h2><p class="sub">${esc(i.setName)} · Nr. ${esc(i.nr)}</p><div id="pb">${priceBox(i)}</div>${check ? '<p class="warn">Edition bitte prüfen</p>' : ''}${cmLink(i)}</div></div>
      <form><label class="wide">Edition<select name="print">${prints.map(p => `<option value="${esc(p.id)}"${p.id === card.id ? ' selected' : ''}>${esc(p.set_name)} (${esc(p.set.toUpperCase())}) Nr. ${esc(p.collector_number)} · ${eur(p.prices.eur ? +p.prices.eur : p.prices.eur_foil ? +p.prices.eur_foil : null)}</option>`).join('')}</select></label>${fields(i)}
      <div class="acts"><button class="main">${mode?.label ?? 'Zur Sammlung'}</button>${mode ? `<button type="button" id="del" class="danger">${mode.drop}</button>` : ''}<button type="button" id="close">${mode ? 'Schließen' : 'Verwerfen'}</button></div></form>`;
    const f = s.querySelector('form');
    f.print.onchange = () => { keep = readForm(f); card = prints.find(p => p.id === f.print.value); check = false; draw(); };
    f.finish.onchange = () => { $('pb').innerHTML = priceBox({ ...i, finish: f.finish.value }); };
    $('close').onclick = () => s.close();
    if (mode) $('del').onclick = () => { s.close(); mode.remove(); };
    f.onsubmit = async e => {
      e.preventDefault(); const o = readForm(f); s.close(); if (mode) return mode.save(card, o);
      await db.set('folder', o.folder);
      const undo = await add(card, o); toast(`${card.name} hinzugefügt`, 'Rückgängig', undo);
    };
    s.keepForm = () => { keep = readForm(f); };
  };
  draw(); if (!s.open) s.showModal();
  if (!r.prints) try { // weitere Editionen nachladen
    const all = await sf.printsOf(card);
    if (s.open && all.length && prints.length === 1) { prints = all.some(p => p.id === card.id) ? all : [card, ...all]; s.keepForm(); draw(); }
  } catch { /* Auswahl bleibt bei der erkannten Edition */ }
}
function openEdit(key) {
  const i = cards.find(c => c.key === key), s = $('sheet'); if (!i) return;
  const gain = i.buy != null && price(i) != null ? (price(i) - i.buy) * i.qty : null;
  s.innerHTML = `<div class="card">${pic(i.img, '', false)}<div><h2>${esc(i.name)}</h2><p class="sub">${esc(i.setName)} · Nr. ${esc(i.nr)}</p><div id="pb">${priceBox(i)}</div>${gain != null ? `<p class="${gain < 0 ? 'down' : 'up'}">${gain < 0 ? 'Verlust' : 'Gewinn'} ${eur(Math.abs(gain))}</p>` : ''}${cmLink(i)}</div></div>
    <form>${fields(i)}<div class="acts"><button class="main">Speichern</button><button type="button" id="del" class="danger">Entfernen</button><button type="button" id="close">Schließen</button></div></form>`;
  const f = s.querySelector('form');
  f.finish.onchange = () => { $('pb').innerHTML = priceBox({ ...i, finish: f.finish.value }); };
  $('close').onclick = () => s.close();
  const drop = async () => { cards = cards.filter(c => c.key !== key); await db.delCard(key); };
  $('del').onclick = async () => { await drop(); s.close(); changed(); toast(`${i.name} entfernt`, 'Rückgängig', async () => { await db.putCards([merge(i)]); changed(); }); };
  f.onsubmit = async e => { e.preventDefault(); const o = readForm(f); await drop(); await db.putCards([merge({ ...i, ...o })]); s.close(); changed(); toast('Gespeichert'); };
  s.showModal();
}

// ---------- Ansichten ----------
const facts = c => `${esc(c.set.toUpperCase())} ${esc(c.nr)} · ${esc(c.lang.toUpperCase())} · ${esc(c.cond)}${c.finish !== 'nonfoil' ? ' · ' + esc(FIN[c.finish]) : ''}`;
const delta = c => c.delta ? `<small class="${c.delta < 0 ? 'down' : 'up'}">${c.delta > 0 ? '+' : ''}${eur(c.delta)}</small>` : '';
const row = c => `<li><button class="row" data-key="${esc(c.key)}">${pic(c.thumb)}<span><b>${c.qty > 1 ? c.qty + ' × ' : ''}${esc(c.name)}</b><small><i class="gem ${rar(c.rarity)}"></i>${facts(c)}${c.folder ? ' · ' + esc(c.folder) : ''}</small></span><span class="r"><b>${price(c) == null ? '–' : eur(worth(c))}</b>${c.qty > 1 ? `<small>je ${eur(price(c))}</small>` : ''}${delta(c)}</span></button></li>`;
const cell = c => `<li><button class="cell" data-key="${esc(c.key)}">${pic(c.img)}${c.qty > 1 ? `<span class="n">${c.qty}×</span>` : ''}${c.finish !== 'nonfoil' ? '<span class="foil">Foil</span>' : ''}<b>${esc(c.name)}</b><small><i class="gem ${rar(c.rarity)}"></i>${esc(c.set.toUpperCase())} ${esc(c.nr)}<span>${price(c) == null ? '–' : eur(worth(c))}</span></small></button></li>`;

// ---------- Ordner und Auswahl ----------
let folders = [], folder = null; // folder: null = alle, '' = ohne Ordner, sonst Name
let sel = null, aim = null; // sel: Menge gewählter Schlüssel; aim: Ziel {folder} oder {deck}
let grid = true;
const allFolders = () => {
  const m = new Map(); for (const f of [...folders, ...cards.map(c => c.folder)]) if (f && !m.has(fkey(f))) m.set(fkey(f), f);
  return [...m.values()].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
};
const canon = f => { f = (f ?? '').trim(); return allFolders().find(x => fkey(x) === fkey(f)) ?? f; };
const inFolder = (c, f) => f === null || fkey(c.folder) === fkey(f);
const saveFolders = () => db.set('folders', folders);
function snapshot() { // merkt sich Karten und Ordner für „Rückgängig“
  const c = structuredClone(cards), f = [...folders], at = folder;
  return async () => { cards = c; folders = f; folder = at; await Promise.all([db.replaceCards(cards), saveFolders()]); changed(); };
}
async function setFolder(keys, name) {
  const move = cards.filter(c => keys.has(c.key) && fkey(c.folder) !== fkey(name));
  cards = cards.filter(c => !move.includes(c));
  for (const c of move) merge({ ...c, folder: name });
  await db.replaceCards(cards); return move.reduce((s, c) => s + c.qty, 0);
}
async function newFolder() {
  const r = await ask('Neuer Ordner', 'Name', '', 'Ordner anlegen'); if (!r) return null;
  const name = canon(r.text); if (!folders.includes(name)) { folders.push(name); await saveFolders(); }
  return name;
}
async function moveSel(name) {
  const undo = snapshot(), n = await setFolder(sel, name); endSel(); changed();
  toast(name ? `${many(n, 'Karte', 'Karten')} in „${name}“ verschoben` : `${many(n, 'Karte', 'Karten')} aus dem Ordner genommen`, 'Rückgängig', undo);
}
function startSel(target = null) {
  sel = new Set(); aim = target; if (target) { folder = null; $('filter').value = ''; $('color').value = ''; }
  $('selbar').hidden = false; document.body.classList.add('selecting'); renderList(); drawSel();
}
function endSel() { sel = null; aim = null; $('selbar').hidden = true; document.body.classList.remove('selecting'); renderList(); }
function drawSel() {
  const picked = cards.filter(c => sel.has(c.key)), n = picked.reduce((s, c) => s + c.qty, 0), list = visible();
  const deck = aim?.deck && decks.all().find(d => d.id === aim.deck), dis = n ? '' : ' disabled';
  $('selbar').innerHTML = `<p><b>${n ? many(n, 'Karte', 'Karten') + ' gewählt' : 'Karten antippen'}</b><button data-s="all">${list.length && list.every(c => sel.has(c.key)) ? 'Keine' : 'Alle'}</button><button data-s="x">Abbrechen</button></p><div>${aim ? `<button class="main" data-s="aim"${dis}>In „${esc(deck ? deck.name : aim.folder)}“ legen</button>` : `<button class="main" data-s="move"${dis}>In Ordner</button><button data-s="deck"${dis}>In Deck</button><button data-s="del" class="danger"${dis}>Entfernen</button>`}</div>`;
}
async function toDeck(id) {
  const picked = cards.filter(c => sel.has(c.key));
  try { await decks.addFromCollection(id, picked); endSel(); deckTab('mine'); decks.open(id); show('decks'); } catch (e) { toast(e.message); }
}
const choose = (title, list, extra) => new Promise(done => { // Auswahlliste im Dialog
  const s = sheet(`<h2>${esc(title)}</h2><div class="choices">${list.map((x, i) => `<button data-i="${i}">${esc(x.label)}<small>${esc(x.info ?? '')}</small></button>`).join('')}<button class="main" data-i="new">${esc(extra)}</button><button data-i="x">Abbrechen</button></div>`);
  s.querySelector('.choices').onclick = e => { const b = e.target.closest('button'); if (!b) return; s.close(); done(b.dataset.i === 'x' ? null : b.dataset.i === 'new' ? 'new' : list[b.dataset.i]); };
});
const selAct = {
  x: endSel,
  all() { const l = visible(), every = l.every(c => sel.has(c.key)); l.forEach(c => every ? sel.delete(c.key) : sel.add(c.key)); renderList(); drawSel(); },
  aim() { return aim.deck ? toDeck(aim.deck) : moveSel(aim.folder); },
  async move() {
    const r = await choose('Wohin verschieben?', [...allFolders().map(f => ({ f, label: f, info: many(cards.filter(c => inFolder(c, f)).reduce((s, c) => s + c.qty, 0), 'Karte', 'Karten') })), { f: '', label: 'Ohne Ordner' }], 'Neuer Ordner');
    const f = r === 'new' ? await newFolder() : r?.f; if (f != null && sel) await moveSel(f);
  },
  async deck() {
    const r = await choose('In welches Deck?', decks.all().map(d => ({ id: d.id, label: d.name, info: many(d.cards.reduce((s, c) => s + c.qty, 0), 'Karte', 'Karten') })), 'Neues Deck');
    const id = r === 'new' ? (await decks.create())?.id : r?.id; if (id && sel) await toDeck(id);
  },
  async del() {
    const undo = snapshot(), gone = cards.filter(c => sel.has(c.key)); cards = cards.filter(c => !sel.has(c.key));
    await db.replaceCards(cards); endSel(); changed(); toast(`${many(gone.reduce((s, c) => s + c.qty, 0), 'Karte', 'Karten')} entfernt`, 'Rückgängig', undo);
  },
};
const folderAct = {
  fill() { startSel({ folder }); },
  async name() {
    const r = await ask('Ordner umbenennen', 'Name', folder); if (!r) return;
    const old = folder, clash = allFolders().find(f => fkey(f) === fkey(r.text) && fkey(f) !== fkey(old)); if (clash) return toast(`„${clash}“ gibt es schon.`);
    const undo = snapshot(); folders = [...folders.filter(f => fkey(f) !== fkey(old)), r.text];
    cards.forEach(c => { if (inFolder(c, old)) { c.folder = r.text; c.key = keyOf(c); } });
    folder = r.text; await Promise.all([db.replaceCards(cards), saveFolders()]); changed(); toast('Ordner umbenannt', 'Rückgängig', undo);
  },
  async del() {
    const old = folder, undo = snapshot(), keys = new Set(cards.filter(c => inFolder(c, old)).map(c => c.key));
    folders = folders.filter(f => fkey(f) !== fkey(old)); await setFolder(keys, ''); await saveFolders(); folder = null; changed();
    toast(`Ordner „${old}“ gelöscht. Die Karten bleiben in der Sammlung.`, 'Rückgängig', undo);
  },
};

function visible() {
  const q = norm($('filter').value), col = $('color').value;
  const list = cards.filter(c => inFolder(c, folder) && (!q || norm(`${c.name} ${c.set} ${c.setName} ${c.folder ?? ''}`).includes(q)) && (!col || (col === 'C' ? !c.colors.length : col === 'M' ? c.colors.length > 1 : c.colors.length === 1 && c.colors[0] === col)));
  const by = { added: (a, b) => b.added - a.added, price: (a, b) => worth(b) - worth(a), name: (a, b) => a.name.localeCompare(b.name), set: (a, b) => a.set.localeCompare(b.set) || a.nr.localeCompare(b.nr, undefined, { numeric: true }) };
  return list.sort(by[$('sort').value]);
}
function renderList() {
  if (folder && !allFolders().some(f => fkey(f) === fkey(folder))) folder = null;
  const here = cards.filter(c => inFolder(c, folder)), num = l => l.reduce((s, c) => s + c.qty, 0), sum = l => l.reduce((s, c) => s + worth(c), 0);
  const n = num(here), none = here.filter(c => price(c) == null).length, top = here.reduce((m, c) => c.art && (!m || (price(c) ?? 0) > (price(m) ?? 0)) ? c : m, null);
  $('total').textContent = eur(sum(here));
  const b = here.filter(c => c.buy != null && price(c) != null), g = b.reduce((s, c) => s + (price(c) - c.buy) * c.qty, 0);
  $('totalsub').textContent = `${many(n, 'Karte', 'Karten')}, ${here.length} verschiedene${b.length ? ` · ${g < 0 ? 'Verlust' : 'Gewinn'} ${eur(Math.abs(g))}` : ''}${none ? ` · ${none} ohne Preis` : ''}`;
  $('ltitle').textContent = folder === null ? 'Sammlung' : folder || 'Ohne Ordner';
  $('hero').className = `mframe hero ${top ? frameOf(top.colors) : 'fM'}`; $('heroart').innerHTML = pic(top?.art, 'art', false);
  $('credit').textContent = top?.artist ? `Illustration: ${top.artist} © Wizards of the Coast` : '';
  const fs = allFolders(), tab = (f, label) => { const l = cards.filter(c => inFolder(c, f)); return `<button data-f="${f === null ? '*' : esc('=' + f)}"${folder === f ? ' aria-current="true"' : ''}><b>${esc(label)}</b><small>${num(l)} · ${eur(sum(l))}</small></button>`; };
  $('shelf').innerHTML = tab(null, 'Alle Karten') + fs.map(f => tab(f, f)).join('') + (fs.length ? tab('', 'Ohne Ordner') : '') + '<button data-f="+" class="new"><b>+ Ordner</b><small>anlegen</small></button>';
  $('ftools').hidden = !folder || !!sel; $('select').hidden = !cards.length || !!sel; $('view').textContent = grid ? 'Als Liste' : 'Als Bilder';
  const list = visible();
  $('cards').className = grid ? 'grid' : '';
  $('cards').innerHTML = list.slice(0, shown).map(grid ? cell : row).join('') || `<li class="empty">${!cards.length ? 'Noch keine Karten. Scanne die erste oder importiere eine CSV unter „Werte“.' : here.length ? 'Keine Karte passt zum Filter.' : 'Dieser Ordner ist leer. Tippe auf „Karten einsortieren“.'}</li>`;
  if (sel) $('cards').querySelectorAll('[data-key]').forEach(e => e.setAttribute('aria-pressed', sel.has(e.dataset.key)));
  $('more').hidden = list.length <= shown;
}
function renderMore() {
  const at = Math.min(...cards.map(c => c.priceAt ?? 0));
  $('pinfo').textContent = guideDate() ? `Quelle: Cardmarket-Preisliste vom ${new Date(guideDate()).toLocaleDateString('de-AT')} (Trendpreis).` : `Quelle: Cardmarket-Preise über Scryfall, einmal täglich neu.${cards.length ? ` Stand: ${at ? new Date(at).toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' }) : 'unbekannt'}.` : ''}`;
  $('top').innerHTML = cards.filter(price).sort((a, b) => price(b) - price(a)).slice(0, 10).map(row).join('') || '<li class="empty">Noch keine bewerteten Karten.</li>';
}
function renderHistory(h) {
  const el = $('history'); if (h.length < 2) { el.innerHTML = '<p class="small">Der Verlauf erscheint ab dem zweiten Tag. Pro Tag wird ein Wert gespeichert.</p>'; return; }
  const w = 700, H = 150, max = Math.max(...h.map(x => x.v), 1), t = h.map(x => +new Date(x.d)), span = t.at(-1) - t[0] || 1;
  const pts = h.map((x, i) => `${(t[i] - t[0]) / span * w},${120 - x.v / max * 95}`).join(' ');
  const dt = d => new Date(d).toLocaleDateString('de-AT');
  el.innerHTML = `<svg viewBox="0 0 ${w} ${H}" preserveAspectRatio="none" role="img" aria-label="Sammlungswert von ${eur(h[0].v)} auf ${eur(h.at(-1).v)}"><polyline points="${pts}" fill="none" stroke="#c4391f" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><p class="small">${dt(h[0].d)}: ${eur(h[0].v)} · ${dt(h.at(-1).d)}: ${eur(h.at(-1).v)}</p>`;
}
async function refresh(quiet) {
  if (!cards.length && !decks.ids().length) return quiet || toast('Die Sammlung ist noch leer.');
  $('refresh').disabled = true; $('refresh').textContent = 'Wird aktualisiert …';
  try {
    await loadGuide();
    const map = await sf.collection([...new Set([...cards.map(c => c.id), ...decks.ids()])]);
    const hit = cards.filter(c => map.has(c.id));
    for (const c of hit) {
      Object.assign(c, priceFields(map.get(c.id)), metaFields(map.get(c.id)));
      const now = price(c), old = c.lastPrice; c.delta = now != null && old != null ? Math.round((now - old) * 100) / 100 : 0;
      if (now != null) c.lastPrice = now;
    }
    await db.putCards(hit); await decks.update(c => { if (map.has(c.id)) Object.assign(c, priceFields(map.get(c.id)), metaFields(map.get(c.id))); }); await changed();
    if (!quiet) toast(`${hit.length} von ${cards.length} Einträgen aktualisiert`);
  } catch (e) { if (!quiet) toast(e.message); }
  $('refresh').disabled = false; $('refresh').textContent = 'Preise aktualisieren';
}

// ---------- Suche ----------
let sugT;
function suggest() {
  const q = $('q').value.trim(); clearTimeout(sugT);
  if (q.length < 2) { $('hits').innerHTML = ''; return; }
  sugT = setTimeout(async () => {
    try { await base(); } catch (e) { return toast(e.message); }
    if ($('q').value.trim() !== q) return;
    $('hits').innerHTML = index.suggest(q, 6).map(n => `<button data-n="${esc(n)}">${esc(n)}</button>`).join('') + `<button data-de="${esc(q)}">Deutschen Namen „${esc(q)}“ suchen</button>`;
  }, 150);
}
async function pick(b) {
  b.disabled = true;
  try {
    let prints, lang = 'en';
    if (b.dataset.n) prints = await sf.printsByName(b.dataset.n);
    else {
      const raw = b.dataset.de.replace(/[^\p{L}\s-]/gu, ' ').split(/\s+/).filter(Boolean);
      const list = raw.length ? (await sf.byForeignName(raw, 'de')).sort((x, y) => bestSimilarity(b.dataset.de, sf.printedName(y) ?? '') - bestSimilarity(b.dataset.de, sf.printedName(x) ?? '')) : [];
      prints = list[0] ? await sf.printsOf(list[0]) : []; lang = 'de';
    }
    if (prints.length) {
      $('q').value = ''; $('hits').innerHTML = ''; const r = { card: bestPrint(prints), prints, lang, exact: prints.length === 1 };
      if (fix) { await stackAdd(r); fails = fails.filter(x => x !== fix); fix = null; drawFails(); toast(`${r.card.name} liegt im Stapel`); } else found(r); }
    else toast('Keine Karte gefunden. Schreibweise prüfen.');
  } catch (e) { toast(e.message); }
  b.disabled = false;
}

// ---------- Import / Export ----------
async function doExport() {
  if (!cards.length) return toast('Die Sammlung ist noch leer.');
  download('\uFEFF' + toCSV(cards, price), `kartenarchiv-${today()}.csv`, 'text/csv');
}
async function doImport(file) {
  const rows = parseCSV(await file.text()).map(fromRow), ok = rows.filter(r => r.id || (r.set && r.nr));
  if (!ok.length) return toast('Keine lesbaren Karten. Nötig: Spalte „Scryfall ID“ oder „Set code“ und „Collector number“.');
  toast(`${ok.length} Zeilen werden importiert …`);
  try {
    const map = await sf.collection([...new Set(ok.filter(r => r.id).map(r => r.id))]); const touched = new Set(); let miss = rows.length - ok.length;
    for (const r of ok) {
      const c = r.id ? map.get(r.id) : await sf.bySetNumber(r.set, r.nr);
      if (!c) { miss++; continue; }
      const { finish, cond, lang, qty, buy, folder } = r; touched.add(merge(toItem(c, { finish, cond, lang, qty, buy, folder: canon(folder) })));
    }
    await db.putCards([...touched]); changed(); toast(`Import fertig: ${rows.length - miss} Zeilen übernommen${miss ? `, ${miss} nicht gefunden` : ''}`);
  } catch (e) { cards = await db.allCards(); changed(); toast(`Import abgebrochen: ${e.message}`); }
}

// Vollsicherung: Karten, Ordner, Decks, Stapel und Wertverlauf in einer Datei
function download(text, name, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new File([text], name, { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
const collect = async () => ({ app: 'kartenarchiv', version: 1, date: today(), cards, folders, stack, decks: decks.all(), history: await db.get('history') ?? [] });
async function backup() { download(JSON.stringify(await collect()), `kartenarchiv-sicherung-${today()}.json`, 'application/json'); }
const okCard = c => c && ['id', 'name', 'set', 'nr', 'lang', 'cond', 'finish'].every(k => typeof c[k] === 'string') && c.qty > 0 && Array.isArray(c.colors);
const okDeck = x => x && typeof x.id === 'string' && typeof x.name === 'string' && Array.isArray(x.cards) && x.cards.every(c => typeof c?.name === 'string' && c.qty > 0 && Array.isArray(c.colors) && ['main', 'side', 'commander'].includes(c.board));
// Ersetzt alle Daten durch eine Sicherung. Liefert die Rückgängig-Funktion oder null bei ungültigen Daten.
async function applyData(d) {
  if (d?.app !== 'kartenarchiv' || !Array.isArray(d.cards) || !d.cards.every(okCard) || !Array.isArray(d.decks ?? []) || !(d.decks ?? []).every(okDeck)) { toast('Das ist keine gültige Sicherung.'); return null; }
  const undoCards = snapshot(), oldDecks = decks.all(), oldStack = stack, oldHist = await db.get('history') ?? [];
  await db.set('history', Array.isArray(d.history) ? d.history : []);
  cards = d.cards.map(c => ({ ...c, qty: Math.round(+c.qty) || 1, key: keyOf(c) })); folders = (d.folders ?? []).map(String); stack = Array.isArray(d.stack) ? d.stack : []; folder = null;
  await Promise.all([db.replaceCards(cards), saveFolders(), saveStack(), decks.replaceAll(d.decks ?? [])]); await changed();
  return async () => { await db.set('history', oldHist); stack = oldStack; await saveStack(); await decks.replaceAll(oldDecks); await undoCards(); };
}
async function restore(file) {
  let d; try { d = JSON.parse(await file.text()); } catch { /* applyData meldet es */ }
  const undo = await applyData(d);
  if (undo) toast(`Wiederhergestellt: ${many(cards.reduce((s, c) => s + c.qty, 0), 'Karte', 'Karten')}, ${many(decks.all().length, 'Deck', 'Decks')}`, 'Rückgängig', undo);
}

// ---------- Start ----------
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.removeAttribute('src'); }, true);
function show(v) {
  if (sel && v !== 'list') endSel();
  for (const x of ['scan', 'list', 'decks', 'more']) $('v-' + x).hidden = x !== v;
  document.querySelectorAll('nav button').forEach(b => b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (v !== 'scan' && stream) stopCam(); scrollTo(0, 0);
}
document.querySelector('nav').onclick = e => {
  const v = e.target.closest('button')?.dataset.v; if (!v) return;
  if (v === 'decks' && !$('v-decks').hidden) decks.open(null); else if (v === 'decks' && !$('buildbox').hidden) builder.show(); // erneutes Antippen führt zur Übersicht
  show(v);
};
$('shelf').onclick = async e => {
  const f = e.target.closest('button')?.dataset.f; if (!f) return; shown = 60;
  if (f === '+') { const n = await newFolder(); if (n == null) return; folder = n; } else folder = f === '*' ? null : f.slice(1);
  renderList(); if (sel) drawSel();
};
$('ftools').onclick = e => folderAct[e.target.closest('button')?.dataset.a]?.();
$('select').onclick = () => startSel();
$('selbar').onclick = e => selAct[e.target.closest('button')?.dataset.s]?.();
$('view').onclick = () => { grid = !grid; db.set('grid', grid); renderList(); };
$('backup').onclick = backup; $('restore').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) restore(f); };
$('cam').onclick = startCam; $('snap').onclick = () => readOnce(still(), frameRect());
$('torch').onclick = async () => { const on = $('torch').ariaPressed !== 'true'; try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); $('torch').ariaPressed = String(on); } catch { toast('Licht lässt sich nicht schalten.'); } };
$('file').onchange = async e => {
  const list = [...e.target.files]; e.target.value = ''; if (list.length) await readPhotos(list);
};
$('jobstop').onclick = () => { if (job) { job.stop = true; job.note = 'Wird beendet'; drawJob(); } };
$('fclear').onclick = () => { fails = []; rest = []; fix = null; drawFails(); };
$('fretry').onclick = () => readPhotos(rest);
$('flist').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  fix = fails[b.dataset.i]; drawFails(); $('q').value = fix.guess ?? ''; suggest(); $('q').focus();
};
$('commit').onclick = stackCommit;
$('sclear').onclick = () => { const old = stack; stack = []; saveStack(); toast('Stapel verworfen', 'Rückgängig', () => { stack = [...old, ...stack]; saveStack(); }); };
$('slist').onclick = ev => {
  const b = ev.target.closest('[data-uid]'), e = b && stack.find(x => x.uid === b.dataset.uid); if (!e) return;
  if (!b.dataset.d) return stackEdit(e);
  e.qty += +b.dataset.d; if (e.qty < 1) stack = stack.filter(x => x !== e); saveStack();
};
$('serial').onchange = e => db.set('serial', e.target.checked);
$('q').oninput = suggest; $('hits').onclick = e => { const b = e.target.closest('button'); if (b) pick(b); };
for (const id of ['filter', 'color', 'sort']) $(id).addEventListener('input', () => { shown = 60; renderList(); if (sel) drawSel(); });
$('more').onclick = () => { shown += 60; renderList(); };
for (const id of ['cards', 'top']) $(id).onclick = e => { const b = e.target.closest('[data-key]'); if (!b) return;
  if (!sel || id !== 'cards') return openEdit(b.dataset.key);
  const k = b.dataset.key, on = !sel.has(k); on ? sel.add(k) : sel.delete(k); b.setAttribute('aria-pressed', on); drawSel();
};
$('refresh').onclick = () => refresh(false); $('export').onclick = doExport;
$('import').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) doImport(f); };
$('wipe').onclick = () => {
  if (!cards.length) return toast('Die Sammlung ist schon leer.');
  toast(`Alle ${cards.length} Einträge löschen?`, 'Endgültig löschen', async () => { await db.clearCards(); cards = []; folder = null; changed(); });
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

cards = await db.allCards(); folders = await db.get('folders') ?? []; grid = await db.get('grid') ?? true;
if (cards.some(c => c.key !== keyOf(c))) { cards.forEach(c => c.key = keyOf(c)); await db.replaceCards(cards); } // ältere Schlüssel angleichen
decks.bind();
function deckTab(t) {
  $('deckbox').hidden = t !== 'mine'; $('buildbox').hidden = t !== 'ideas';
  $('dseg').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === t));
  if (t === 'ideas') builder.show();
}
$('dseg').onclick = e => { const t = e.target.dataset.t; if (t) deckTab(t); };
await builder.init({ cards: () => cards, show });
await decks.init({ tab: deckTab, cards: () => cards, index: () => index, base, pickFor: id => { if (!cards.length) return toast('Die Sammlung ist noch leer.'); show('list'); startSel({ deck: id }); } });
$('serial').checked = !!await db.get('serial'); stack = await db.get('stack') ?? [];
await loadGuide(); renderStack(); await changed();
cloud.init({ collect, apply: applyData });
base().catch(e => status(e.message)); // Kartennamen im Hintergrund laden
if (cards.some(c => c.art === undefined || Date.now() - (c.priceAt ?? 0) > 864e5)) refresh(true); // alte Einträge erhalten so auch Bild und Manawert
