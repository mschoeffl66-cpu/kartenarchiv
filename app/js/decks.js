// Bereich "Decks": Übersicht, Deckansicht, Karten hinzufügen, Listen.
import * as db from './db.js';
import * as sf from './scryfall.js';
import { $, esc, eur, many, opts, toast, pips, frameOf, pic, sheet, ask } from './ui.js';
import { FORMATS, toItem } from './model.js';
import { price, details } from './prices.js';
import { norm } from './match.js';
import * as R from './deckrules.js';

let decks = [], openId = null, ctx;
const cur = () => decks.find(d => d.id === openId);
const COLORS = ['W', 'U', 'B', 'R', 'G'];
const colorsOf = d => { const s = new Set((d.cards.some(c => c.board === 'commander') ? d.cards.filter(c => c.board === 'commander') : d.cards).flatMap(c => c.colors)); return COLORS.filter(c => s.has(c)); };
const coverOf = d => d.cards.find(c => c.id === d.cover) ?? d.cards.find(c => c.board === 'commander') ?? d.cards.filter(c => !R.isLand(c)).sort((a, b) => (price(b) ?? 0) - (price(a) ?? 0))[0] ?? d.cards[0];
const value = d => d.cards.reduce((s, c) => s + (price(c) ?? 0) * c.qty, 0);
function owned() { const m = new Map(); for (const c of ctx.cards()) m.set(c.oracle, (m.get(c.oracle) ?? 0) + c.qty); return m; }
const save = () => { render(); return db.set('decks', decks); };
const undoable = () => { const old = structuredClone(decks), id = openId; return () => { decks = old; openId = id; save(); }; };

export async function init(c) { ctx = c; decks = await db.get('decks') ?? []; render(); }
export const all = () => decks;
export const ids = () => decks.flatMap(d => d.cards.map(c => c.id));
export function replaceAll(list) { decks = list; openId = null; return save(); }
export function update(fn) { decks.forEach(d => d.cards.forEach(fn)); return save(); }
export function open(id) { openId = id; render(); scrollTo(0, 0); }

// ---------- Karten einfügen ----------
const entry = (c, qty, board) => { const f = c.finishes?.includes('nonfoil') ? 'nonfoil' : c.finishes?.[0] ?? 'nonfoil'; return toItem(c, { finish: f, qty, board }); };
function put(d, e) {
  const old = d.cards.find(c => c.oracle === e.oracle && c.board === e.board);
  if (old) old.qty += e.qty; else d.cards.push(e);
}
const cheapest = list => list.filter(c => c.prices.eur).sort((a, b) => a.prices.eur - b.prices.eur)[0] ?? list[0];
// Karten aus der Sammlung: vorhandene Stückzahl, höchstens die erlaubte Anzahl
export async function addFromCollection(id, picked) {
  const d = decks.find(x => x.id === id); if (!d) return;
  const map = await sf.collection([...new Set(picked.map(c => c.id))]), sum = new Map(); let n = 0;
  for (const c of picked) { const e = sum.get(c.oracle) ?? { id: c.id, qty: 0 }; e.qty += c.qty; sum.set(c.oracle, e); }
  const undo = undoable();
  for (const { id: cid, qty } of sum.values()) {
    const c = map.get(cid); if (!c) continue;
    const e = entry(c, 1, 'main'), has = R.count(d.cards.filter(x => x.oracle === e.oracle)), add = Math.min(qty, R.limit(d, e) - has);
    if (add > 0) { e.qty = add; put(d, e); n += add; }
  }
  await save(); toast(n ? `${many(n, 'Karte', 'Karten')} in „${d.name}“` : 'Diese Karten sind schon in erlaubter Anzahl im Deck.', n ? 'Rückgängig' : '', undo);
}
async function addByName(name) {
  const d = cur(), own = ctx.cards().find(c => c.name === name);
  const c = (own && (await sf.collection([own.id])).get(own.id)) || cheapest(await sf.printsByName(name));
  if (!c) return toast('Keine Karte gefunden.');
  const first = d.format === 'commander' && !d.cards.some(x => x.board === 'commander') && /Legendary.*Creature/.test(c.type_line ?? '');
  put(d, entry(c, 1, first ? 'commander' : 'main')); await save(); toast(first ? `${c.name} ist jetzt Commander` : `${c.name} hinzugefügt`);
}
async function importList(d, text) {
  const rows = R.parseList(text); if (!rows.length) return toast('Keine Karten in der Liste gefunden.');
  toast(`${many(rows.length, 'Zeile wird', 'Zeilen werden')} gelesen …`);
  const exact = rows.filter(r => r.set && r.nr), found = await sf.lookup([...exact.map(r => ({ set: r.set, collector_number: r.nr })), ...rows.map(r => ({ name: r.name.split(/\s*\/\/?\s*/)[0] }))]);
  const byNr = new Map(found.map(c => [`${c.set}/${c.collector_number}`, c])), byName = new Map();
  for (const c of found) for (const k of [c.name, c.name.split(' // ')[0]]) byName.set(norm(k), c);
  const undo = undoable(), miss = []; let n = 0, slow = 0;
  for (const r of rows) {
    const x = byNr.get(`${r.set}/${r.nr}`), same = x && [x.name, x.name.split(' // ')[0]].some(k => norm(k) === norm(r.name.split(/\s*\/\/?\s*/)[0]));
    let c = same ? x : byName.get(norm(r.name.split(/\s*\/\/?\s*/)[0]));
    if (!c) { miss.push(r.name); continue; }
    if (!c.prices.eur && !same && slow++ < 12) c = cheapest(await sf.printsByName(c.name)) ?? c; // Ausgabe ohne Marktpreis ersetzen
    put(d, entry(c, r.qty, r.board)); n += r.qty;
  }
  await save();
  if (miss.length) sheet(`<h2>${n} übernommen, ${miss.length} nicht gefunden</h2><p>Verwende die englischen Kartennamen und prüfe die Schreibweise:</p><ul class="plain">${miss.map(m => `<li>${esc(m)}</li>`).join('')}</ul><div class="acts"><button class="main" data-x>Schließen</button></div>`).querySelector('[data-x]').onclick = () => $('sheet').close();
  else toast(`${many(n, 'Karte', 'Karten')} übernommen`, 'Rückgängig', undo);
}

// Übernimmt einen Vorschlag des Deckbauers. Eigene Ausgaben haben Vorrang vor der günstigsten.
export async function adopt(name, format, rows) {
  const own = new Map(); for (const c of ctx.cards()) if (!own.has(c.name)) own.set(c.name, c.id);
  const id = r => own.get(r.name) ?? r.id, map = await sf.collection([...new Set(rows.map(id))]);
  const d = { id: crypto.randomUUID(), name: name.slice(0, 60), format, cards: [], at: Date.now() }, undo = undoable(); let miss = 0;
  for (const r of rows) { const c = map.get(id(r)); if (c) put(d, entry(c, r.qty, r.board)); else miss += r.qty; }
  if (!d.cards.length) throw new Error('Scryfall hat keine Karten geliefert. Bitte später noch einmal versuchen.');
  decks.unshift(d); ctx.tab('mine'); open(d.id); await save();
  toast(`Deck übernommen${miss ? `, ${miss} Karten nicht gefunden` : ''}`, 'Rückgängig', undo);
}

// ---------- Dialoge ----------
const fmtField = v => `<label>Format<select name="format">${opts(FORMATS, v)}</select></label>`;
export async function create() {
  const r = await ask('Neues Deck', 'Name', '', 'Deck anlegen', fmtField('commander')); if (!r) return null;
  const d = { id: crypto.randomUUID(), name: r.text, format: r.format, cards: [], at: Date.now() };
  decks.unshift(d); await save(); return d;
}
function editCard(d, c) {
  const p = details(c), have = owned().get(c.oracle) ?? 0;
  const s = sheet(`<div class="card">${pic(c.img, '', false)}<div><h2>${esc(c.name)}</h2><p class="sub">${esc(c.type)}</p><div class="price">${eur(p.trend)}</div><p class="sub">${esc(c.setName)}<br>${have ? `${have} in deiner Sammlung` : 'Nicht in deiner Sammlung'}</p></div></div>
    <form><label>Anzahl<input name="qty" type="number" min="1" max="99" value="${c.qty}" inputmode="numeric" required></label><label>Bereich<select name="board">${opts({ main: 'Hauptdeck', side: 'Sideboard', commander: 'Commander' }, c.board)}</select></label>
    <div class="acts"><button class="main">Speichern</button><button type="button" data-a="cover">Als Titelbild</button><button type="button" data-a="del" class="danger">Entfernen</button><button type="button" data-a="x">Schließen</button></div></form>`);
  s.querySelector('form').onsubmit = e => {
    e.preventDefault(); const f = e.target, n = Math.max(1, Math.round(+f.qty.value || 1)); d.cards = d.cards.filter(x => x !== c);
    put(d, { ...c, qty: n, board: f.board.value }); s.close(); save();
  };
  s.querySelector('.acts').onclick = e => {
    const a = e.target.dataset.a; if (!a) return; s.close();
    if (a === 'cover') { d.cover = c.id; save(); }
    if (a === 'del') { const undo = undoable(); d.cards = d.cards.filter(x => x !== c); save(); toast(`${c.name} entfernt`, 'Rückgängig', undo); }
  };
}
export async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { sheet(`<h2>Liste kopieren</h2><textarea rows="12" readonly>${esc(text)}</textarea>`); }
}
const act = {
  back() { open(null); },
  async edit() { const d = cur(), r = await ask('Deck bearbeiten', 'Name', d.name, 'Speichern', fmtField(d.format)); if (r) { d.name = r.text; d.format = r.format; save(); } },
  del() { const d = cur(), undo = undoable(); decks = decks.filter(x => x !== d); openId = null; save(); toast(`„${d.name}“ gelöscht`, 'Rückgängig', undo); },
  own() { ctx.pickFor(cur().id); },
  copy() { copy(R.toList(cur()), 'Deckliste kopiert'); },
  miss() { const d = cur(); copy(R.toList(d, R.ownership(d, owned()).miss), 'Fehlende Karten kopiert'); },
  paste() {
    const d = cur(), s = sheet('<h2>Deckliste einfügen</h2><form class="one"><label>Eine Karte pro Zeile, mit englischem Namen<textarea name="list" rows="10" required placeholder="4 Lightning Bolt&#10;1 Sol Ring&#10;&#10;Sideboard&#10;2 Duress"></textarea></label><div class="acts"><button class="main">Übernehmen</button><button type="button" data-x>Abbrechen</button></div></form>');
    s.querySelector('[data-x]').onclick = () => s.close();
    s.querySelector('form').onsubmit = async e => { e.preventDefault(); const t = e.target.list.value; s.close(); try { await importList(d, t); } catch (x) { toast(x.message); } };
  },
};

// ---------- Darstellung ----------
const tile = d => {
  const c = coverOf(d), n = R.mainCount(d);
  return `<button class="mframe ${frameOf(colorsOf(d))}" data-deck="${esc(d.id)}"><span class="plate"><b>${esc(d.name)}</b>${d.cards.length ? pips(colorsOf(d)) : ''}</span>${pic(c?.art, 'art')}<span class="plate line"><span>${esc(FORMATS[d.format])}, ${n}${d.format === 'free' ? '' : '/' + R.target(d)}</span><span>${eur(value(d))}</span></span></button>`;
};
export function render() {
  const d = cur(), box = $('deckbox'); $('dseg').hidden = !!d;
  if (!d) {
    box.innerHTML = `<header class="head"><h1>Decks</h1><button class="main" id="newdeck">Neues Deck</button></header>` + (decks.length ? `<div class="tiles">${decks.map(tile).join('')}</div>` : '<div class="empty"><p>Noch kein Deck. Lege eines an oder hol dir unter „Vorschläge“ Ideen, die zu deinen Karten passen.</p></div>');
    return;
  }
  const c = coverOf(d), n = R.mainCount(d), own = R.ownership(d, owned()), cost = [...own.miss].reduce((s, [x, k]) => s + (price(x) ?? 0) * k, 0), bad = R.problems(d), cv = R.curve(d), top = Math.max(...cv, 1);
  box.innerHTML = `<button class="link" data-act="back">‹ Alle Decks</button>
    <div class="mframe hero ${frameOf(colorsOf(d))}"><div class="plate"><h1>${esc(d.name)}</h1>${d.cards.length ? pips(colorsOf(d)) : ''}</div>${pic(c?.art, 'art', false)}<div class="plate line"><span>${esc(FORMATS[d.format])}, ${n}${d.format === 'free' ? '' : '/' + R.target(d)} Karten</span><b>${eur(value(d))}</b></div>
    ${d.cards.length ? `<div class="textbox"><p><b>${own.have} von ${own.need}</b> Karten besitzt du.${own.miss.size ? ` Der Rest kostet etwa <b>${eur(cost)}</b>.` : ''}</p><div class="meter"><i style="width:${own.have / own.need * 100}%"></i></div>${bad.length ? `<ul class="issues">${bad.map(b => `<li>${esc(b)}</li>`).join('')}</ul>` : d.format !== 'free' ? `<p class="good">Regelgerecht für ${esc(FORMATS[d.format])}</p>` : ''}</div>` : ''}</div>
    ${c?.artist ? `<p class="credit">Illustration: ${esc(c.artist)} © Wizards of the Coast</p>` : ''}
    <div class="find in"><label for="dq">Karte hinzufügen</label><input id="dq" type="search" autocomplete="off" placeholder="Englischer Name"><div id="dhits"></div></div>
    <div class="bar flat"><button data-act="own" class="main">Aus der Sammlung</button><button data-act="paste">Liste einfügen</button>${d.cards.length ? '<button data-act="copy">Liste kopieren</button>' : ''}${own.miss.size ? '<button data-act="miss">Fehlende kopieren</button>' : ''}</div>
    ${d.cards.length ? `<h2>Manakurve</h2><div class="curve" role="img" aria-label="${cv.map((v, i) => `${i === 7 ? '7 oder mehr' : i} Mana: ${v}`).join(', ')}">${cv.map((v, i) => `<div><span>${v || ''}</span><i style="height:${v / top * 84}px"></i><b>${i === 7 ? '7+' : i}</b></div>`).join('')}</div>` : ''}
    ${R.grouped(d.cards).map(g => `<h2>${g.name} <small>${g.n}</small></h2><ul class="dl">${g.list.map(x => { const k = own.miss.get(x), i = d.cards.indexOf(x); return `<li><button class="row" data-card="${i}">${pic(x.thumb)}<span><b>${esc(x.name)}</b><small>${k ? `<span class="warn">${k === x.qty ? 'Fehlt' : `${k} fehlen`}</span>` : 'Vorhanden'}</small></span><span class="r">${eur(price(x))}</span></button><span class="qty"><button data-card="${i}" data-d="-1" aria-label="${esc(x.name)}: eine weniger">−</button>${x.qty}<button data-card="${i}" data-d="1" aria-label="${esc(x.name)}: eine mehr">+</button></span></li>`; }).join('')}</ul>`).join('')}
    <div class="bar flat end"><button data-act="edit">Name und Format</button><button data-act="del" class="danger">Deck löschen</button></div>`;
}
let t;
export function bind() {
  const box = $('deckbox');
  box.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'newdeck') { const d = await create(); if (d) open(d.id); return; }
    if (b.dataset.deck) return open(b.dataset.deck);
    if (b.dataset.act) return act[b.dataset.act]();
    if (b.dataset.add) { b.disabled = true; try { await addByName(b.dataset.add); } catch (x) { toast(x.message); b.disabled = false; } return; }
    const d = cur(), c = d?.cards[b.dataset.card]; if (!c) return;
    if (!b.dataset.d) return editCard(d, c);
    c.qty += +b.dataset.d; if (c.qty < 1) d.cards = d.cards.filter(x => x !== c); save();
  };
  box.addEventListener('input', e => {
    if (e.target.id !== 'dq') return; clearTimeout(t); const q = e.target.value.trim();
    t = setTimeout(async () => {
      try { await ctx.base(); } catch (x) { return toast(x.message); }
      if ($('dhits') && $('dq').value.trim() === q) $('dhits').innerHTML = q.length < 2 ? '' : ctx.index().suggest(q, 6).map(n => `<button data-add="${esc(n)}">${esc(n)}</button>`).join('');
    }, 150);
  });
}
