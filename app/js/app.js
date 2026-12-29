import * as db from './db.js';
import * as sf from './scryfall.js';
import * as ocr from './ocr.js';
import { NameIndex, norm, bestSimilarity, parseFooter } from './match.js';
import { toCSV, parseCSV, fromRow } from './csv.js';
import { loadGuide, guideDate, details, price } from './prices.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const eur = v => v == null ? '–' : v.toLocaleString('de-AT', { style: 'currency', currency: 'EUR' });
const LANG = { de: 'Deutsch', en: 'Englisch', fr: 'Französisch', it: 'Italienisch', es: 'Spanisch', pt: 'Portugiesisch', ja: 'Japanisch' };
const COND = { M: 'Mint', NM: 'Near Mint', EX: 'Excellent', GD: 'Good', LP: 'Light Played', PL: 'Played', PO: 'Poor' };
const FIN = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched Foil' };
const opts = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${esc(k)}"${k === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');
const today = () => new Date().toLocaleDateString('sv');

let cards = [], index = null, sets = [], setCodes = new Set(), shown = 60;

// ---------- Hinweise ----------
let toastT;
function toast(msg, label, fn) {
  const t = $('toast'); t.textContent = ''; t.append(Object.assign(document.createElement('span'), { textContent: msg }));
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { t.textContent = ''; fn(); }; t.append(b); }
  clearTimeout(toastT); toastT = setTimeout(() => t.textContent = '', label ? 7000 : 4500);
}
const status = s => { if ($('status').textContent !== s) $('status').textContent = s; };

// ---------- Stammdaten ----------
let loading;
const base = () => loading ??= Promise.all([sf.cardNames(), sf.sets()]).then(([n, s]) => {
  index = new NameIndex(n); sets = s; setCodes = new Set(s.map(x => x.code));
}).catch(e => { loading = null; throw e; });

// ---------- Erkennung ----------
const bestPrint = list => list.find(c => c.prices.eur) ?? list.find(c => c.prices.eur_foil) ?? list[0];
const nrKey = s => String(s).replace(/^0+/, '').toLowerCase();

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
  let same = f.number ? prints.filter(c => nrKey(c.collector_number) === nrKey(f.number)) : [];
  if (f.set && same.some(c => c.set === f.set)) same = same.filter(c => c.set === f.set);
  if (f.total && same.length > 1) { const t = same.filter(c => sets.find(s => s.code === c.set)?.size === f.total); if (t.length) same = t; }
  return { card: same[0] ?? local ?? bestPrint(prints), prints, lang, exact: same.length === 1 };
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
  if (!navigator.mediaDevices?.getUserMedia) return status('Kamera braucht HTTPS. Nutze „Foto wählen“.');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
  } catch (e) { return status(e.name === 'NotAllowedError' ? 'Kamerazugriff wurde abgelehnt. Erlaube ihn in den Browser-Einstellungen.' : 'Keine Kamera gefunden. Nutze „Foto wählen“.'); }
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
    return `<li><button class="row" data-uid="${e.uid}"><img src="${esc(i.thumb)}" alt=""><span><b>${esc(i.name)}</b><small>${esc(i.set.toUpperCase())} ${esc(i.nr)} · ${esc(i.lang.toUpperCase())}${i.finish !== 'nonfoil' ? ' · ' + esc(FIN[i.finish]) : ''}</small>${e.check ? '<small class="warn">Edition prüfen</small>' : ''}</span><span class="r">${eur(price(i))}</span></button><span class="qty"><button data-uid="${e.uid}" data-d="-1" aria-label="${esc(i.name)}: eine weniger">−</button>${e.qty}<button data-uid="${e.uid}" data-d="1" aria-label="${esc(i.name)}: eine mehr">+</button></span></li>`;
  }).join('');
}
async function stackCommit() {
  if (!stack.length) return;
  const batch = stack, folder = $('sfolder').value.trim(), before = new Map(cards.map(c => [c.key, { ...c }]));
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
const priceFields = c => ({ eur: c.prices?.eur ?? null, eurFoil: c.prices?.eur_foil ?? null, cmId: c.cardmarket_id ?? null, cmUrl: c.purchase_uris?.cardmarket ?? null, priceAt: Date.now() });
const toItem = (c, o) => ({
  id: c.id, oracle: c.oracle_id ?? c.card_faces?.[0]?.oracle_id, name: c.name, set: c.set, setName: c.set_name, nr: c.collector_number, rarity: c.rarity,
  colors: c.color_identity ?? [], type: c.type_line ?? '', finishes: c.finishes, img: sf.image(c), thumb: sf.image(c, 'small'), ...priceFields(c), ...o,
});
const keyOf = i => [i.id, i.finish, i.lang, i.cond, norm(i.folder ?? '')].join('|');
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
  renderList(); renderMore();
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
  <datalist id="folders">${[...new Set(cards.map(c => c.folder).filter(Boolean))].map(f => `<option value="${esc(f)}">`).join('')}</datalist>`;
const readForm = f => ({ finish: f.finish.value, cond: f.cond.value, lang: f.lang.value, qty: Math.max(1, Math.round(+f.qty.value || 1)), buy: f.buy.value === '' ? null : +f.buy.value, folder: f.folder.value.trim() });

async function openAdd(r, mode) { // mode: Bearbeiten eines Stapel-Eintrags
  const s = $('sheet'); let card = r.card, prints = r.prints ?? [r.card], check = !r.exact;
  let keep = mode?.keep ?? { finish: '', lang: r.lang ?? 'en', cond: 'NM', qty: 1, buy: null, folder: await db.get('folder') ?? '' };
  const draw = () => {
    if (!card.finishes.includes(keep.finish)) keep.finish = card.finishes[0];
    const i = toItem(card, keep);
    s.innerHTML = `<div class="card"><img src="${esc(i.img)}" alt=""><div><h2>${esc(i.name)}</h2><p class="sub">${esc(i.setName)} · Nr. ${esc(i.nr)}</p><div id="pb">${priceBox(i)}</div>${check ? '<p class="warn">Edition bitte prüfen</p>' : ''}${cmLink(i)}</div></div>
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
  s.innerHTML = `<div class="card"><img src="${esc(i.img)}" alt=""><div><h2>${esc(i.name)}</h2><p class="sub">${esc(i.setName)} · Nr. ${esc(i.nr)}</p><div id="pb">${priceBox(i)}</div>${gain != null ? `<p class="${gain < 0 ? 'down' : 'up'}">${gain < 0 ? 'Verlust' : 'Gewinn'} ${eur(Math.abs(gain))}</p>` : ''}${cmLink(i)}</div></div>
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
const row = c => `<li><button class="row" data-key="${esc(c.key)}">${c.thumb ? `<img src="${esc(c.thumb)}" alt="" loading="lazy">` : '<span class="noimg"></span>'}<span><b>${c.qty > 1 ? c.qty + ' × ' : ''}${esc(c.name)}</b><small>${esc(c.set.toUpperCase())} ${esc(c.nr)} · ${esc(c.lang.toUpperCase())} · ${esc(c.cond)}${c.finish !== 'nonfoil' ? ' · ' + esc(FIN[c.finish]) : ''}${c.folder ? ' · ' + esc(c.folder) : ''}</small></span><span class="r"><b>${price(c) == null ? '–' : eur(worth(c))}</b>${c.qty > 1 ? `<small>je ${eur(price(c))}</small>` : ''}${c.delta ? `<small class="${c.delta < 0 ? 'down' : 'up'}">${c.delta > 0 ? '+' : ''}${eur(c.delta)}</small>` : ''}</span></button></li>`;
function renderList() {
  const n = cards.reduce((s, c) => s + c.qty, 0), t = total(), none = cards.filter(c => price(c) == null).length;
  $('total').textContent = eur(t);
  const b = cards.filter(c => c.buy != null && price(c) != null), g = b.reduce((s, c) => s + (price(c) - c.buy) * c.qty, 0);
  $('totalsub').textContent = `${n} ${n === 1 ? 'Karte' : 'Karten'}, ${cards.length} verschiedene${b.length ? ` · ${g < 0 ? 'Verlust' : 'Gewinn'} ${eur(Math.abs(g))}` : ''}${none ? ` · ${none} ohne Preis` : ''}`;
  const q = norm($('filter').value), col = $('color').value;
  const list = cards.filter(c => (!q || norm(`${c.name} ${c.set} ${c.setName} ${c.folder ?? ''}`).includes(q)) && (!col || (col === 'C' ? !c.colors.length : col === 'M' ? c.colors.length > 1 : c.colors.length === 1 && c.colors[0] === col)));
  const by = { added: (a, b) => b.added - a.added, price: (a, b) => worth(b) - worth(a), name: (a, b) => a.name.localeCompare(b.name), set: (a, b) => a.set.localeCompare(b.set) || a.nr.localeCompare(b.nr, undefined, { numeric: true }) };
  list.sort(by[$('sort').value]);
  $('cards').innerHTML = list.slice(0, shown).map(row).join('') || `<li class="empty">${cards.length ? 'Keine Karte passt zum Filter.' : 'Noch keine Karten. Scanne die erste oder importiere eine CSV unter „Werte“.'}</li>`;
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
  el.innerHTML = `<svg viewBox="0 0 ${w} ${H}" preserveAspectRatio="none" role="img" aria-label="Sammlungswert von ${eur(h[0].v)} auf ${eur(h.at(-1).v)}"><polyline points="${pts}" fill="none" stroke="#e5bd62" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><p class="small">${dt(h[0].d)}: ${eur(h[0].v)} · ${dt(h.at(-1).d)}: ${eur(h.at(-1).v)}</p>`;
}
async function refresh(quiet) {
  if (!cards.length) return quiet || toast('Die Sammlung ist noch leer.');
  $('refresh').disabled = true; $('refresh').textContent = 'Wird aktualisiert …';
  try {
    await loadGuide();
    const map = await sf.collection([...new Set(cards.map(c => c.id))]);
    const hit = cards.filter(c => map.has(c.id));
    for (const c of hit) {
      Object.assign(c, priceFields(map.get(c.id)));
      const now = price(c), old = c.lastPrice; c.delta = now != null && old != null ? Math.round((now - old) * 100) / 100 : 0;
      if (now != null) c.lastPrice = now;
    }
    await db.putCards(hit); await changed();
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
    if (prints.length) { $('q').value = ''; $('hits').innerHTML = ''; found({ card: bestPrint(prints), prints, lang, exact: prints.length === 1 }); }
    else toast('Keine Karte gefunden. Schreibweise prüfen.');
  } catch (e) { toast(e.message); }
  b.disabled = false;
}

// ---------- Import / Export ----------
async function doExport() {
  if (!cards.length) return toast('Die Sammlung ist noch leer.');
  const f = new File(['\uFEFF' + toCSV(cards, price)], `kartenarchiv-${today()}.csv`, { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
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
      const { finish, cond, lang, qty, buy, folder } = r; touched.add(merge(toItem(c, { finish, cond, lang, qty, buy, folder })));
    }
    await db.putCards([...touched]); changed(); toast(`Import fertig: ${rows.length - miss} Zeilen übernommen${miss ? `, ${miss} nicht gefunden` : ''}`);
  } catch (e) { cards = await db.allCards(); changed(); toast(`Import abgebrochen: ${e.message}`); }
}

// ---------- Start ----------
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.removeAttribute('src'); }, true);
function show(v) {
  for (const x of ['scan', 'list', 'more']) $('v-' + x).hidden = x !== v;
  document.querySelectorAll('nav button').forEach(b => b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (v !== 'scan' && stream) stopCam(); scrollTo(0, 0);
}
document.querySelector('nav').onclick = e => e.target.dataset.v && show(e.target.dataset.v);
$('cam').onclick = startCam; $('snap').onclick = () => readOnce(still(), frameRect());
$('torch').onclick = async () => { const on = $('torch').ariaPressed !== 'true'; try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); $('torch').ariaPressed = String(on); } catch { toast('Licht lässt sich nicht schalten.'); } };
$('file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const b = await createImageBitmap(f); await readOnce(b, ocr.centerRect(b.width, b.height)); } catch { toast('Dieses Bild lässt sich nicht öffnen.'); }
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
for (const id of ['filter', 'color', 'sort']) $(id).addEventListener('input', () => { shown = 60; renderList(); });
$('more').onclick = () => { shown += 60; renderList(); };
for (const id of ['cards', 'top']) $(id).onclick = e => { const b = e.target.closest('[data-key]'); if (b) openEdit(b.dataset.key); };
$('refresh').onclick = () => refresh(false); $('export').onclick = doExport;
$('import').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) doImport(f); };
$('wipe').onclick = () => {
  if (!cards.length) return toast('Die Sammlung ist schon leer.');
  toast(`Alle ${cards.length} Einträge löschen?`, 'Endgültig löschen', async () => { await db.clearCards(); cards = []; changed(); });
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

cards = await db.allCards(); $('serial').checked = !!await db.get('serial'); stack = await db.get('stack') ?? [];
await loadGuide(); renderStack(); await changed();
base().catch(e => status(e.message)); // Kartennamen im Hintergrund laden
if (cards.some(c => Date.now() - (c.priceAt ?? 0) > 864e5)) refresh(true);
