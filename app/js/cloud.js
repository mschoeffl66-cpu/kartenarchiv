// Anmeldung und automatische Sicherung in der Datenbank (Supabase). Jeder Stand hat eine Versionsnummer.
import * as db from './db.js';
import * as auth from './auth.js';
import { HOME } from './config.js';
import { $, esc, many, toast, sheet } from './ui.js';
const WAIT = 8000, GAP = 30000, TABLE = '/rest/v1/snapshots';
let ctx, cfg = null, st = { state: 'off' }, timer, running = null, last = 0, seen = 0, again = false, legacy = false;

const remote = async () => (await auth.authed(`${TABLE}?select=version&order=version.desc&limit=1`))[0]?.version ?? 0;
const read = async v => { const r = await auth.authed(`${TABLE}?select=data&version=eq.${Number(v)}`); if (!r[0]) throw new auth.Problem('Dieser Stand ist nicht mehr vorhanden.', 'error'); return JSON.parse(r[0].data); };
// Fingerabdruck ohne Preise, damit die tägliche Preisaktualisierung keine Sicherung auslöst
const VOLATILE = new Set(['eur', 'eurFoil', 'priceAt', 'delta', 'lastPrice', 'date', 'history', 'art', 'artist', 'legal', 'cmUrl', 'cmId', 'prices', 'any', 'img', 'thumb']);
export async function print(d) {
  const sorted = { ...d, cards: [...d.cards].sort((a, b) => a.key < b.key ? -1 : 1) };
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(sorted, (k, v) => VOLATILE.has(k) ? undefined : v)));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const empty = d => !d.cards.length && !d.decks.length && !d.stack.length && !d.folders.length;
const save = () => db.set('cloud', cfg);
const sum = d => `${many((d.cards ?? []).reduce((s, c) => s + c.qty, 0), 'Karte', 'Karten')}, ${many((d.decks ?? []).length, 'Deck', 'Decks')}`;
function mark(state, msg = '') { st = { state, msg }; render(); }

// ---------- Sichern ----------
export function changed() { if (!cfg || st.state === 'conflict' || st.state === 'token') return; clearTimeout(timer); timer = setTimeout(push, Math.max(WAIT, last + GAP - Date.now())); }
export function push(force = false) {
  if (!cfg) return; if (running) { again = true; return running; }
  clearTimeout(timer);
  return running = (async () => {
    try {
      const data = await ctx.collect(), fp = await print(data);
      if (fp === cfg.fp && force !== true) return mark('ok');
      mark('busy');
      const v = await auth.authed('/rest/v1/rpc/save_snapshot', { method: 'POST', body: JSON.stringify({ expected: cfg.version, summary: sum(data), data: JSON.stringify(data) }) });
      if (!cfg) return;
      if (v == null) return mark('conflict'); // ein anderes Gerät war schneller
      Object.assign(cfg, { version: v, fp, at: Date.now() }); last = Date.now(); await save(); mark('ok');
    } catch (e) { console.error(e); if (cfg) mark(e.kind ?? 'error', e.kind ? e.message : 'Die Sicherung ist fehlgeschlagen. Die App versucht es später erneut.'); }
  })().finally(() => { running = null; if (again) { again = false; changed(); } });
}
async function load(v, asCurrent = true) { // Stand laden und übernehmen
  const undo = await ctx.apply(await read(v));
  if (!undo) return false;
  if (asCurrent) { Object.assign(cfg, { version: v, fp: await print(await ctx.collect()), at: Date.now() }); await save(); mark('ok'); }
  return undo;
}
async function check() { // hat ein anderes Gerät gesichert?
  if (running) return; seen = Date.now();
  const v = await remote();
  if (v === cfg.version) return push();
  if (!v) { cfg.version = 0; return push(true); }
  if (await print(await ctx.collect()) === cfg.fp && await load(v)) return toast('Neuerer Stand geladen');
  mark('conflict');
}
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); if (e.kind) { if (cfg) mark(e.kind, e.message); toast(e.message); } else toast('Das hat nicht geklappt. Bitte später noch einmal versuchen.'); } };

// ---------- Anmelden ----------
const field = (name, label, type, extra) => `<label>${label}<input name="${name}" type="${type}" required ${extra}></label>`;
const MAIL = v => field('email', 'E-Mail', 'email', `autocomplete="email" autocapitalize="off" value="${esc(v)}"`);
const NEW = field('password', 'Neues Passwort (mindestens 10 Zeichen)', 'password', 'minlength="10" maxlength="72" autocomplete="new-password"');
function form(title, intro, fields, ok, links, run) {
  const s = sheet(`<h2>${title}</h2><p>${intro}</p><form class="one">${fields}<p class="issue" role="alert"></p><div class="acts"><button class="main">${ok}</button><button type="button" data-x>Abbrechen</button></div>${links}</form>`), f = s.querySelector('form');
  f.onclick = e => { const g = e.target.closest('[data-go]')?.dataset.go; if (g) account(g, f.email?.value.trim()); if (e.target.closest('[data-x]')) s.close(); };
  f.onsubmit = async e => {
    e.preventDefault(); const b = f.querySelector('.main'), say = f.querySelector('.issue'); b.disabled = true; say.textContent = '';
    try { await run(f); } catch (x) { if (!x.kind) console.error(x); say.textContent = x.kind ? x.message : 'Das hat nicht geklappt. Bitte noch einmal versuchen.'; }
    b.disabled = false;
  };
}
const mailSent = text => { const s = sheet(`<h2>Schau in dein Postfach</h2><p>${text}</p><div class="acts"><button class="main">Zur Anmeldung</button></div>`); s.querySelector('button').onclick = () => account('in'); };
function account(mode = 'in', mail = '') {
  if (mode === 'in') form('Anmelden', 'Deine Sammlung wird dann automatisch online gespeichert.', MAIL(mail) + field('password', 'Passwort', 'password', 'autocomplete="current-password"'), 'Anmelden',
    '<div class="bar flat"><button type="button" data-go="up">Konto erstellen</button><button type="button" data-go="lost">Passwort vergessen</button></div>', async f => entered(await auth.signIn(f.email.value.trim(), f.password.value)));
  if (mode === 'up') form('Konto erstellen', 'Du bekommst eine E-Mail mit einem Link zum Bestätigen.', MAIL(mail) + NEW, 'Konto erstellen', '<div class="bar flat"><button type="button" data-go="in">Ich habe schon ein Konto</button></div>', async f => {
    const s = await auth.signUp(f.email.value.trim(), f.password.value); if (s) return entered(s);
    mailSent('Tippe auf den Link in der E-Mail. Komm danach hierher zurück und melde dich an. Gab es das Konto schon, kommt keine neue E-Mail.');
  });
  if (mode === 'lost') form('Passwort vergessen', 'Du bekommst eine E-Mail mit einem Link für ein neues Passwort.', MAIL(mail), 'Link schicken', '<div class="bar flat"><button type="button" data-go="in">Zurück zur Anmeldung</button></div>', async f => {
    await auth.forgot(f.email.value.trim()); mailSent('Gibt es ein Konto mit dieser Adresse, ist die E-Mail unterwegs. Lege über den Link ein neues Passwort fest.');
  });
}
async function entered(s) {
  const same = cfg?.user === s.id ? cfg : null;
  if (running) await running;
  cfg = same ?? { user: s.id, email: s.email, version: 0, fp: null, at: null }; cfg.email = s.email; legacy = false; await save(); $('sheet').close(); mark('wait');
  await guard(async () => {
    if (same) await check();
    else {
      const v = await remote();
      if (v) {
        const here = await ctx.collect();
        if (empty(here)) { if (await load(v)) return toast('Angemeldet. Deine Sammlung ist da.'); mark('conflict'); return; }
        const there = await read(v); if (await print(there) === await print(here)) { Object.assign(cfg, { version: v, fp: await print(here), at: Date.now() }); await save(); mark('ok'); }
        else { mark('conflict'); return choose(); }
      } else await push(true);
    }
    if (st.state === 'ok') toast('Angemeldet. Ab jetzt wird automatisch gesichert.'); else if (st.state === 'conflict') choose();
  })();
}
const choose = guard(async () => { // zwei verschiedene Stände: der Nutzer entscheidet
  const v = await remote(); if (!v) { cfg.version = 0; return push(true); }
  const there = await read(v), here = await ctx.collect();
  const s = sheet(`<h2>Welcher Stand soll gelten?</h2><p>Dieses Gerät und dein Konto haben unterschiedliche Daten.</p><div class="choices"><button data-c="there">Stand aus dem Konto laden<small>${esc(sum(there))}</small></button><button data-c="here">Dieses Gerät behalten<small>${esc(sum(here))}</small></button><button data-c="x">Später entscheiden</button></div><p class="small">Lädst du den Stand aus dem Konto, werden die Daten auf diesem Gerät ersetzt. Behältst du dieses Gerät, findest du den anderen Stand unter „Ältere Stände“.</p>`);
  s.querySelector('.choices').onclick = guard(async e => {
    const c = e.target.closest('button')?.dataset.c; if (!c) return; s.close();
    if (c === 'there') { const undo = await load(v); if (undo) toast('Stand aus dem Konto geladen', 'Rückgängig', undo); }
    if (c === 'here') { cfg.version = v; await save(); await push(true); }
  });
});
const versions = guard(async () => {
  const list = await auth.authed(`${TABLE}?select=version,summary,created_at&order=version.desc`);
  if (!list.length) return toast('Es gibt noch keine Sicherung.');
  const s = sheet(`<h2>Ältere Stände</h2><p>Wähle einen Stand. Er ersetzt die Daten auf diesem Gerät.</p><div class="choices">${list.map((c, i) => `<button data-i="${i}">${new Date(c.created_at).toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' })}<small>${esc(c.summary)}</small></button>`).join('')}<button data-i="x">Abbrechen</button></div>`);
  s.querySelector('.choices').onclick = guard(async e => {
    const i = e.target.closest('button')?.dataset.i; if (!i) return; s.close(); if (i === 'x') return;
    const undo = await load(list[i].version, false);
    if (undo) { toast('Stand wiederhergestellt', 'Rückgängig', undo); changed(); }
  });
});

// ---------- Anzeige ----------
const old = location.hostname.endsWith('.github.io');
export function render() {
  const note = $('note'); note.hidden = !old && (!!cfg && st.state !== 'token');
  note.innerHTML = old ? `<p><b>Das Kartenarchiv ist umgezogen</b></p><p>${cfg ? `Öffne die neue Adresse in Safari und melde dich dort an. Deine Sammlung ist dann da, sobald hier unter „Werte“ steht: Alles gesichert.` : 'Melde dich zuerst hier an, damit deine Sammlung in dein Konto kommt. Danach öffnest du die neue Adresse und meldest dich dort an.'}</p><p><a href="${HOME}" target="_blank" rel="noopener">${HOME.replace(/^https:\/\/|\/$/g, '')}</a></p>${cfg ? '' : '<button class="main" data-a="in">Anmelden</button>'}`
    : '<p>Melde dich an, damit deine Sammlung online gespeichert wird.</p><button class="main" data-a="in">Anmelden</button>';
  const box = $('cloud');
  if (!cfg) { box.innerHTML = `<p>Mit einem Konto wird jede Änderung automatisch online gespeichert. Nach der Anmeldung siehst du deine Sammlung auf jedem Gerät.</p>${legacy ? '<p class="warn">Die Sicherung über GitHub wurde durch das Konto ersetzt und läuft nicht mehr.</p>' : ''}<div class="bar flat"><button class="main" data-a="in">Anmelden</button><button data-a="up">Konto erstellen</button></div>`; return; }
  const at = cfg.at ? new Date(cfg.at).toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' }) : null, bad = ['token', 'conflict', 'error', 'offline'].includes(st.state);
  const text = { busy: 'Wird gesichert …', conflict: 'In deinem Konto liegt ein anderer Stand. Die Sicherung pausiert, bis du entscheidest.' }[st.state] ?? (st.msg || (at ? 'Alles gesichert.' : 'Noch nicht gesichert.'));
  box.innerHTML = `<p class="${bad ? 'warn' : 'good'}" role="status">${esc(text)}</p><p>Angemeldet als ${esc(cfg.email)}<br>${at ? `Letzte Sicherung: ${at}` : 'Noch keine Sicherung'}</p><div class="bar flat">${st.state === 'conflict' ? '<button class="main" data-a="choose">Stand auswählen</button>' : st.state === 'token' ? '<button class="main" data-a="in">Neu anmelden</button>' : '<button class="main" data-a="push">Jetzt sichern</button>'}<button data-a="versions">Ältere Stände</button><button data-a="off">Abmelden</button></div>`;
}
async function leave() {
  await push(); if (running) await running;
  const go = async () => { clearTimeout(timer); cfg = null; await db.set('cloud', null); await auth.signOut(); mark('off'); toast('Abgemeldet. Die Karten bleiben auf diesem Gerät.'); };
  if (st.state === 'ok') return go();
  const s = sheet('<h2>Trotzdem abmelden?</h2><p>Die letzten Änderungen sind noch nicht in deinem Konto. Sie bleiben auf diesem Gerät.</p><div class="acts"><button class="main">Abmelden</button><button data-x>Abbrechen</button></div>');
  s.querySelector('.main').onclick = () => { s.close(); go(); }; s.querySelector('[data-x]').onclick = () => s.close();
}
export async function init(c) {
  const mail = auth.fromMail();
  ctx = c; cfg = await db.get('cloud') ?? null; if (cfg && !cfg.user) { legacy = true; cfg = null; await db.set('cloud', null); } // früher: GitHub-Schlüssel, hier entfernt
  st = { state: cfg ? 'wait' : 'off' }; render();
  $('cloud').onclick = $('note').onclick = async e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'in' || a === 'up') account(a, cfg?.email); if (a === 'choose') choose(); if (a === 'versions') versions(); if (a === 'off') leave();
    if (a === 'push') { await push(true); toast(st.state === 'ok' ? 'Gesichert' : st.msg || 'Bitte zuerst den Stand auswählen.'); }
  };
  db.listen(changed);
  addEventListener('online', () => cfg && st.state === 'offline' && push());
  document.addEventListener('visibilitychange', () => {
    if (!cfg || ['conflict', 'token'].includes(st.state)) return;
    if (document.hidden) { if (Date.now() - last > 3000) push(); } else if (Date.now() - seen > 30000 && !$('sheet').open) check().catch(e => mark(e.kind ?? 'error', e.message));
  });
  if (mail?.type === 'recovery') return form('Neues Passwort festlegen', 'Damit meldest du dich künftig an.', NEW, 'Speichern', '', async f => { await auth.newPassword(mail.token, f.password.value); account('in'); toast('Passwort gespeichert. Bitte melde dich an.'); });
  if (mail?.type === 'error') toast('Dieser Link ist abgelaufen. Bitte fordere einen neuen an.');
  else if (mail) { const s = sheet('<h2>E-Mail bestätigt</h2><p>Dein Konto ist aktiv. Hast du das Kartenarchiv auf dem Home-Bildschirm, öffne es dort und melde dich an.</p><div class="acts"><button class="main">Hier anmelden</button><button data-x>Schließen</button></div>'); s.querySelector('.main').onclick = () => account('in'); s.querySelector('[data-x]').onclick = () => s.close(); return; }
  if (cfg) { await guard(check)(); if (st.state === 'conflict') toast('In deinem Konto liegt ein anderer Stand.', 'Ansehen', choose); }
}
