// Deckbauer: schlägt Decks vor, die zur Sammlung passen.
import * as db from './db.js';
import { $, esc, eur, many, opts, toast, pip, pips, frameOf, sheet } from './ui.js';
import { FORMATS } from './model.js';
import { adopt, copy } from './decks.js';
import { rank, details, colorsOf } from './suggest.js';

let ctx, data = null, loading = null, res = null, shown = 15;
let f = { format: '', kind: '', colors: [], budget: '', sort: 'have' };
const owned = () => { const m = new Map(); for (const c of ctx.cards()) m.set(c.name, (m.get(c.name) ?? 0) + c.qty); return m; };
const fmt = x => x === 'free' ? 'Freies Format' : FORMATS[x];
const day = s => new Date(s).toLocaleDateString('de-AT');

async function load() {
  const r = await fetch('data/decks.json').catch(() => null);
  if (!r?.ok) throw new Error('Decklisten konnten nicht geladen werden. Internet prüfen.');
  const j = await r.json(); if (j.v !== 1) throw new Error('Bitte die App neu öffnen, sie wurde aktualisiert.');
  return j;
}
export async function init(c) {
  ctx = c; f = { ...f, ...await db.get('builder') };
  const box = $('buildbox');
  box.onchange = e => { const n = e.target.name; if (n in f) { f[n] = e.target.value; update(); } };
  box.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.c) { f.colors = f.colors.includes(b.dataset.c) ? f.colors.filter(x => x !== b.dataset.c) : [...f.colors, b.dataset.c]; update(); }
    else if (b.dataset.i) openDeck(res.list[b.dataset.i]);
    else if (b.dataset.a === 'more') { shown += 15; draw(); }
    else if (b.dataset.a === 'retry') show();
    else if (b.dataset.a === 'scan') ctx.show('scan');
  };
}
function update() { shown = 15; db.set('builder', f); draw(); }
export async function show() {
  if (!ctx.cards().length) { $('buildbox').innerHTML = '<div class="empty"><p>Der Deckbauer vergleicht deine Sammlung mit veröffentlichten Decklisten. Scanne dafür zuerst ein paar Karten.</p><button class="main" data-a="scan">Karten scannen</button></div>'; return; }
  if (!data) {
    $('buildbox').innerHTML = '<p class="empty" role="status">Decklisten werden geladen …</p>';
    try { data = await (loading ??= load()); } catch (e) { loading = null; $('buildbox').innerHTML = `<div class="empty"><p>${esc(e.message)}</p><button data-a="retry">Noch einmal versuchen</button></div>`; return; }
  }
  draw();
}
const tile = (r, i) => {
  const [form, kind, title, info, date, , , seen] = r.d, cols = colorsOf(data, r.d);
  return `<button class="mframe ${frameOf(cols)}" data-i="${i}"><span class="plate"><b>${esc(title)}</b>${pips(cols)}</span><span class="textbox"><span class="big"><b>${Math.floor(r.share * 100)} %</b><span>${r.own} von ${r.need} Karten vorhanden</span></span><span class="meter"><i style="width:${r.share * 100}%"></i></span><span class="fact">${r.cost ? `Fehlende Karten: etwa <b>${eur(r.cost)}</b>` : '<b class="up">Du kannst es sofort bauen</b>'}</span></span><span class="plate line"><span>${esc(fmt(form))}</span><span>${kind ? `Fertigdeck, ${esc(info)}` : seen > 1 ? `${seen.toLocaleString('de-AT')} ähnliche Turnierdecks` : `Turnierdeck vom ${day(date)}`}</span></span></button>`;
};
function draw() {
  res = rank(data, owned(), { ...f, budget: f.budget === '' ? Infinity : +f.budget });
  const n = ctx.cards().reduce((s, c) => s + c.qty, 0), top = res.list[0]?.share ?? 0;
  $('buildbox').innerHTML = `<p>${many(n, 'Karte', 'Karten')} aus deiner Sammlung, verglichen mit ${res.checked.toLocaleString('de-AT')} Decklisten.</p>
    <div class="filters"><label>Format<select name="format">${opts({ '': 'Alle Formate', ...FORMATS }, f.format)}</select></label>
    <label>Herkunft<select name="kind">${opts({ '': 'Alle Decks', 0: 'Turnierdecks', 1: 'Fertigdecks' }, f.kind)}</select></label>
    <label>Fehlende Karten kosten<select name="budget">${opts({ '': 'egal', 0: 'nichts', 10: 'bis 10 €', 25: 'bis 25 €', 50: 'bis 50 €', 100: 'bis 100 €', 250: 'bis 250 €' }, f.budget)}</select></label>
    <label>Reihenfolge<select name="sort">${opts({ have: 'Vollständigste', cost: 'Günstigste' }, f.sort)}</select></label>
    <div class="cols" role="group" aria-label="Nur diese Farben">${['W', 'U', 'B', 'R', 'G'].map(c => `<button data-c="${c}" aria-pressed="${f.colors.includes(c)}">${pip(c)}</button>`).join('')}<span>${f.colors.length ? 'Nur diese Farben' : 'Alle Farben'}</span></div></div>
    ${res.list.length && top < .3 ? '<p class="note">Zu deiner Sammlung passt noch kein Deck wirklich gut. Mit jeder gescannten Karte werden die Vorschläge besser.</p>' : ''}
    ${res.list.length ? `<div class="tiles">${res.list.slice(0, shown).map(tile).join('')}</div>` : '<p class="empty">Kein passendes Deck. Lockere die Filter.</p>'}
    ${res.list.length > shown ? '<button class="wide-btn" data-a="more">Mehr Vorschläge</button>' : ''}
    <p class="small src">Turnierdecks bis ${day(data.to)} (MTGO, Melee, Topdeck, Cards Realm) aus <a href="https://github.com/fbettega/MTG_decklistcache" target="_blank" rel="noopener">MTG_decklistcache</a>, Fertigdecks aus <a href="https://github.com/taw/magic-preconstructed-decks-data" target="_blank" rel="noopener">magic-preconstructed-decks</a>. Standardländer gelten als vorhanden, das Sideboard zählt nicht mit. Preise: günstigste Ausgabe laut Cardmarket-Trend.</p>`;
}
function openDeck(r) {
  if (!r) return;
  const d = r.d, l = details(data, d, owned()), cols = colorsOf(data, d), side = l.filter(x => x.board === 'side'), core = l.filter(x => x.board !== 'side'), sc = side.reduce((s, x) => s + x.miss * x.price, 0);
  const li = (x, n) => `<li><span>${n} × ${esc(x.name)}</span><span>${x.price && !x.basic ? eur(n * x.price) : ''}</span></li>`;
  const part = (t, a) => a.length ? `<h3>${t}</h3><ul class="lines">${a.join('')}</ul>` : '';
  const s = sheet(`<h2>${esc(d[2])}</h2><p class="sub">${pips(cols)} ${esc(fmt(d[0]))}${d[3] ? ', ' + esc(d[3]) : ''}, ${day(d[4])}</p>
    <p><b>${r.own} von ${r.need}</b> Karten vorhanden. ${r.cost ? `Fehlende Karten: etwa <b>${eur(r.cost)}</b>.` : 'Dir fehlt nichts.'}</p>
    <div class="acts"><button class="main" data-a="take">Als Deck übernehmen</button>${r.cost ? '<button data-a="copy">Fehlende kopieren</button>' : ''}<button data-a="x">Schließen</button></div>
    ${part('Das fehlt dir', core.filter(x => x.miss).sort((a, b) => b.miss * b.price - a.miss * a.price).map(x => li(x, x.miss)))}
    ${part('Das hast du', core.filter(x => x.have).map(x => li(x, x.have)))}
    ${part(`Sideboard${sc ? `, fehlend etwa ${eur(sc)}` : ''}`, side.map(x => `<li><span>${x.qty} × ${esc(x.name)}</span><span>${x.miss ? `${x.miss} fehlt` : 'Vorhanden'}</span></li>`))}
    ${/^https:\/\//.test(d[5]) ? `<a href="${esc(d[5])}" target="_blank" rel="noopener">Quelle ansehen</a>` : ''}`);
  s.querySelector('.acts').onclick = async e => {
    const b = e.target.closest('button'), a = b?.dataset.a;
    if (a === 'x') s.close();
    if (a === 'copy') { s.close(); copy(core.filter(x => x.miss).map(x => `${x.miss} ${x.name}`).join('\n'), 'Fehlende Karten kopiert'); }
    if (a === 'take') { b.disabled = true; b.textContent = 'Wird übernommen …'; try { await adopt(d[2], d[0], l); s.close(); } catch (x) { b.disabled = false; b.textContent = 'Als Deck übernehmen'; toast(x.message); } }
  };
}
