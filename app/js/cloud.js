// Automatische Sicherung in ein privates GitHub-Repository des Nutzers.
// Der Schlüssel liegt nur in der lokalen Datenbank und ist nie Teil einer Sicherung.
import * as db from './db.js';
import { $, esc, many, toast, sheet } from './ui.js';
const FILE = 'sicherung.json', REPO = 'kartenarchiv-daten', WAIT = 8000, GAP = 30000;
let ctx, cfg = null, st = { state: 'off' }, timer, running = null, last = 0, again = false;

class Problem extends Error { constructor(m, kind) { super(m); this.kind = kind; } }
async function api(path, { token = cfg.token, raw = false, ...o } = {}) {
  let r;
  try { r = await fetch('https://api.github.com' + path, { cache: 'no-store', ...o, headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', ...(o.body ? { 'Content-Type': 'application/json' } : {}) } }); }
  catch { throw new Problem('Keine Verbindung zu GitHub. Die App versucht es später erneut.', 'offline'); }
  if (r.ok) return raw ? r.text() : r.json();
  if (r.status === 401) throw new Problem('Der Schlüssel ist ungültig oder abgelaufen. Bitte neu einrichten.', 'token');
  if (r.status === 429 || r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0') throw new Problem('GitHub bremst gerade. Die App versucht es später erneut.', 'offline');
  if (r.status === 403) throw new Problem('Dem Schlüssel fehlt das Recht „Contents: Read and write“.', 'token');
  const e = new Problem(`GitHub meldet Fehler ${r.status}.`, 'error'); e.status = r.status; throw e;
}
const root = (c = cfg) => `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
const none = e => { if (e.status === 404 || e.status === 409) return null; throw e; };
const remote = async () => (await api(`${root()}/contents/${FILE}`).catch(none))?.sha ?? null;
const readBlob = async sha => JSON.parse(await api(`${root()}/git/blobs/${sha}`, { raw: true }));

// Eine Karte je Zeile: Git speichert dann nur die Unterschiede
const pack = d => '{' + Object.entries(d).map(([k, v]) => `${JSON.stringify(k)}:${Array.isArray(v) ? `[\n${v.map(x => JSON.stringify(x)).join(',\n')}\n]` : JSON.stringify(v)}`).join(',\n') + '}\n';
// Fingerabdruck ohne Preise, damit die tägliche Preisaktualisierung keine Sicherung auslöst
const VOLATILE = new Set(['eur', 'eurFoil', 'priceAt', 'delta', 'lastPrice', 'date', 'history', 'art', 'artist', 'legal', 'cmUrl', 'cmId', 'prices', 'any', 'img', 'thumb']);
export async function print(d) {
  const sorted = { ...d, cards: [...d.cards].sort((a, b) => a.key < b.key ? -1 : 1) };
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(sorted, (k, v) => VOLATILE.has(k) ? undefined : v)));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const base64 = text => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(new Blob([text])); });
const empty = d => !d.cards.length && !d.decks.length && !d.stack.length && !d.folders.length;
const save = () => db.set('cloud', cfg);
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
      const n = data.cards.reduce((s, c) => s + c.qty, 0), body = { message: `Sicherung: ${many(n, 'Karte', 'Karten')}, ${many(data.decks.length, 'Deck', 'Decks')}`, content: await base64(pack(data)) };
      if (cfg.sha) body.sha = cfg.sha;
      let r;
      try { r = await api(`${root()}/contents/${FILE}`, { method: 'PUT', body: JSON.stringify(body) }); }
      catch (e) {
        if (![409, 422].includes(e.status)) throw e.status === 404 ? new Problem('Das Repository wurde nicht gefunden, oder der Schlüssel hat keinen Zugriff darauf.', 'token') : e;
        if (await remote() === cfg.sha) throw e; // kein echter Konflikt
        return mark('conflict');
      }
      Object.assign(cfg, { sha: r.content.sha, fp, at: Date.now() }); last = Date.now(); await save(); mark('ok');
    } catch (e) { console.error(e); mark(e.kind ?? 'error', e.kind ? e.message : 'Die Sicherung ist fehlgeschlagen. Die App versucht es später erneut.'); }
  })().finally(() => { running = null; if (again) { again = false; changed(); } });
}
async function load(sha, asCurrent = true) { // Stand laden und übernehmen
  const undo = await ctx.apply(await readBlob(sha));
  if (!undo) return false;
  if (asCurrent) { Object.assign(cfg, { sha, fp: await print(await ctx.collect()), at: Date.now() }); await save(); mark('ok'); }
  return undo;
}
async function check() { // beim Start: hat ein anderes Gerät gesichert?
  const sha = await remote();
  if (sha === cfg.sha) return push();
  const clean = await print(await ctx.collect()) === cfg.fp;
  if (!sha) { cfg.sha = null; return push(true); }
  if (clean && await load(sha)) return toast('Neuerer Stand aus GitHub geladen');
  mark('conflict');
}
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); if (e.kind) { mark(e.kind, e.message); toast(e.message); } else toast('Das hat nicht geklappt. Bitte später noch einmal versuchen.'); } };

// ---------- Einrichten ----------
const tokenUrl = 'https://github.com/settings/personal-access-tokens/new?name=Kartenarchiv&description=Automatische+Sicherung&contents=write&expires_in=365';
function setup() {
  const s = sheet(`<h2>Automatische Sicherung einrichten</h2>
    <ol class="steps"><li><b>Privaten Speicherplatz anlegen</b><a href="https://github.com/new?name=${REPO}&visibility=private" target="_blank" rel="noopener">Repository auf GitHub anlegen</a><span>„Private“ muss ausgewählt sein. Dann „Create repository“ antippen.</span></li>
    <li><b>Schlüssel erstellen</b><a href="${esc(tokenUrl)}" target="_blank" rel="noopener">Schlüssel auf GitHub erstellen</a><span>Bei „Repository access“ wähle „Only select repositories“ und dann ${REPO}. Bei „Permissions“ muss „Contents“ auf „Read and write“ stehen. Danach „Generate token“ antippen und den Schlüssel kopieren.</span></li>
    <li><b>Schlüssel hier einfügen</b><span>Er bleibt auf diesem Gerät. Gib ihn niemandem weiter.</span></li></ol>
    <form class="one"><label>Schlüssel<input name="token" type="password" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…"></label><label>Name des Repositorys<input name="repo" type="text" required autocapitalize="off" spellcheck="false" value="${esc(cfg?.repo ?? REPO)}"></label><p class="issue" role="alert"></p><div class="acts"><button class="main">Verbinden</button><button type="button" data-x>Abbrechen</button></div></form>`);
  const f = s.querySelector('form'), say = m => { f.querySelector('.issue').textContent = m; };
  s.querySelector('[data-x]').onclick = () => s.close();
  f.onsubmit = async e => {
    e.preventDefault(); const b = f.querySelector('.main'); b.disabled = true; say('');
    try { await connect(f.token.value.trim(), f.repo.value.trim()); }
    catch (x) { say(x.kind ? x.message : 'Verbindung fehlgeschlagen. Bitte noch einmal versuchen.'); }
    b.disabled = false;
  };
}
async function connect(token, name) {
  let [owner, repo] = name.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').split('/').filter(Boolean);
  if (!repo) { repo = owner; owner = (await api('/user', { token })).login; }
  const info = await api(root({ owner, repo }), { token }).catch(none);
  if (!info) throw new Problem(`„${owner}/${repo}“ wurde nicht gefunden. Prüfe den Namen und ob der Schlüssel für dieses Repository gilt.`, 'setup');
  if (info.private !== true) throw new Problem('Dieses Repository ist öffentlich. Deine Sammlung wäre für alle sichtbar. Bitte wähle ein privates.', 'setup');
  const old = cfg; cfg = { owner: info.owner.login, repo: info.name, token, sha: null, fp: null, at: null };
  let sha; try { sha = await remote(); } catch (e) { cfg = old; throw e; }
  const here = await ctx.collect();
  if (sha && old?.sha === sha && old.owner === cfg.owner && old.repo === cfg.repo) Object.assign(cfg, { sha, fp: old.fp, at: old.at }); // nur Schlüssel erneuert
  await save();
  if (sha && !cfg.sha) { if (empty(here)) { if (await load(sha)) { $('sheet').close(); return toast('Verbunden. Deine Sammlung wurde wiederhergestellt.'); } } mark('conflict'); $('sheet').close(); return choose(); }
  $('sheet').close(); await push(); if (st.state === 'ok') toast('Verbunden. Die Sicherung läuft ab jetzt automatisch.'); else if (st.msg) toast(st.msg);
}
const choose = guard(async () => { // zwei verschiedene Stände: der Nutzer entscheidet
  const sha = await remote(); if (!sha) { cfg.sha = null; return push(true); }
  const there = await readBlob(sha), here = await ctx.collect(), sum = d => `${many((d.cards ?? []).reduce((s, c) => s + c.qty, 0), 'Karte', 'Karten')}, ${many((d.decks ?? []).length, 'Deck', 'Decks')}`;
  const s = sheet(`<h2>Welcher Stand soll gelten?</h2><p>Dieses Gerät und GitHub haben unterschiedliche Daten.</p><div class="choices"><button data-c="there">Stand aus GitHub laden<small>${esc(sum(there))}</small></button><button data-c="here">Dieses Gerät behalten<small>${esc(sum(here))}</small></button><button data-c="x">Später entscheiden</button></div><p class="small">Der andere Stand geht nicht verloren, solange er schon auf GitHub gesichert war. Du findest ihn dann unter „Ältere Stände“.</p>`);
  s.querySelector('.choices').onclick = guard(async e => {
    const c = e.target.closest('button')?.dataset.c; if (!c) return; s.close();
    if (c === 'there') { const undo = await load(sha); if (undo) toast('Stand aus GitHub geladen', 'Rückgängig', undo); }
    if (c === 'here') { cfg.sha = sha; await save(); await push(true); }
  });
});
const versions = guard(async () => {
  const list = await api(`${root()}/commits?path=${FILE}&per_page=30`).catch(none) ?? [];
  if (!list.length) return toast('Es gibt noch keine Sicherung.');
  const s = sheet(`<h2>Ältere Stände</h2><p>Wähle einen Stand. Er ersetzt die Daten auf diesem Gerät.</p><div class="choices">${list.map((c, i) => `<button data-i="${i}">${new Date(c.commit.committer.date).toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' })}<small>${esc(c.commit.message.split('\n')[0].replace(/^Sicherung: /, ''))}</small></button>`).join('')}<button data-i="x">Abbrechen</button></div>`);
  s.querySelector('.choices').onclick = guard(async e => {
    const i = e.target.closest('button')?.dataset.i; if (!i) return; s.close(); if (i === 'x') return;
    const f = await api(`${root()}/contents/${FILE}?ref=${list[i].sha}`), undo = await load(f.sha, false);
    if (undo) { toast('Stand wiederhergestellt', 'Rückgängig', undo); changed(); }
  });
});

// ---------- Anzeige ----------
export function render() {
  const box = $('cloud'); if (!box) return;
  if (!cfg) { box.innerHTML = '<p>Sichert jede Änderung von selbst in ein privates GitHub-Repository. So kannst du alles zurückholen, auch auf einem neuen iPhone.</p><button class="main" data-a="setup">Einrichten</button>'; return; }
  const at = cfg.at ? new Date(cfg.at).toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' }) : null, bad = ['token', 'conflict', 'error', 'offline'].includes(st.state);
  const text = { busy: 'Wird gesichert …', conflict: 'Auf GitHub liegt ein anderer Stand. Die Sicherung pausiert, bis du entscheidest.' }[st.state] ?? (st.msg || (at ? 'Alles gesichert.' : 'Noch nicht gesichert.'));
  box.innerHTML = `<p class="${bad ? 'warn' : 'good'}" role="status">${esc(text)}</p><p>${at ? `Letzte Sicherung: ${at}` : 'Noch keine Sicherung'} in <a href="https://github.com/${esc(cfg.owner)}/${esc(cfg.repo)}" target="_blank" rel="noopener">${esc(cfg.repo)}</a></p><div class="bar flat">${st.state === 'conflict' ? '<button class="main" data-a="choose">Stand auswählen</button>' : st.state === 'token' ? '<button class="main" data-a="setup">Neu einrichten</button>' : '<button class="main" data-a="push">Jetzt sichern</button>'}<button data-a="versions">Ältere Stände</button><button data-a="off">Trennen</button></div>`;
}
export async function init(c) {
  ctx = c; cfg = await db.get('cloud') ?? null; st = { state: cfg ? 'wait' : 'off' }; render();
  $('cloud').onclick = async e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'setup') setup(); if (a === 'choose') choose(); if (a === 'versions') versions();
    if (a === 'push') { await push(true); toast(st.state === 'ok' ? 'Gesichert' : st.msg || 'Bitte zuerst den Stand auswählen.'); }
    if (a === 'off') { const old = cfg; cfg = null; clearTimeout(timer); await db.set('cloud', null); render(); toast('Automatische Sicherung getrennt. Daten und Sicherungen bleiben erhalten.', 'Rückgängig', async () => { cfg = old; await save(); mark('ok'); changed(); }); }
  };
  db.listen(changed);
  addEventListener('online', () => cfg && st.state === 'offline' && push());
  document.addEventListener('visibilitychange', () => { if (cfg && !['conflict', 'token'].includes(st.state) && Date.now() - last > 3000) push(); });
  if (cfg) { await guard(check)(); if (st.state === 'conflict') toast('Auf GitHub liegt ein anderer Stand.', 'Ansehen', choose); }
}
