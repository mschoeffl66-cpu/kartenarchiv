// Konto bei Supabase: registrieren, anmelden, Passwort vergessen. Die Sitzung liegt nur in der lokalen Datenbank.
import * as db from './db.js';
import { SUPABASE, KEY, HOME } from './config.js';
export class Problem extends Error { constructor(m, kind) { super(m); this.kind = kind; } }
const TEXT = {
  invalid_credentials: 'E-Mail oder Passwort stimmt nicht.',
  email_not_confirmed: 'Bitte bestätige zuerst deine E-Mail-Adresse. Den Link findest du in deinem Postfach.',
  user_already_exists: 'Für diese E-Mail gibt es schon ein Konto. Bitte melde dich an.', email_exists: 'Für diese E-Mail gibt es schon ein Konto. Bitte melde dich an.',
  weak_password: 'Das Passwort ist zu leicht zu erraten. Bitte wähle ein längeres.', same_password: 'Das ist dein bisheriges Passwort. Bitte wähle ein neues.',
  over_email_send_rate_limit: 'Es wurden gerade zu viele E-Mails verschickt. Bitte versuche es in einer Stunde wieder.', over_request_rate_limit: 'Zu viele Versuche. Bitte warte ein paar Minuten.',
  email_address_not_authorized: 'An diese Adresse kann noch keine E-Mail geschickt werden. Nutze die Adresse deines Supabase-Kontos.',
  email_address_invalid: 'Diese E-Mail-Adresse ist ungültig.', validation_failed: 'Bitte prüfe E-Mail und Passwort.', signup_disabled: 'Neue Konten sind abgeschaltet.',
};
export async function request(path, { token, ...o } = {}) {
  let r;
  try { r = await fetch(SUPABASE + path, { cache: 'no-store', ...o, headers: { apikey: KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(o.body ? { 'Content-Type': 'application/json' } : {}) } }); }
  catch { throw new Problem('Keine Verbindung zur Datenbank. Die App versucht es später erneut.', 'offline'); }
  const text = await r.text(); let b = null; try { b = text ? JSON.parse(text) : null; } catch { /* keine JSON-Antwort */ }
  if (r.ok) return b;
  const code = b?.error_code ?? b?.code;
  const e = r.status >= 500 ? new Problem('Die Datenbank antwortet gerade nicht. Nach längerer Pause muss sie im Supabase-Dashboard mit „Resume project“ gestartet werden.', 'offline')
    : r.status === 429 && !TEXT[code] ? new Problem(TEXT.over_request_rate_limit, 'offline') : new Problem(TEXT[code] ?? `Die Datenbank meldet Fehler ${r.status}.`, 'error');
  e.status = r.status; throw e;
}
const post = (path, body, token, method = 'POST') => request(path, { method, body: JSON.stringify(body), token });
const back = `?redirect_to=${encodeURIComponent(HOME)}`;
const keep = async t => { const s = { access: t.access_token, refresh: t.refresh_token, exp: Date.now() + t.expires_in * 1000, id: t.user.id, email: t.user.email }; await db.set('session', s); return s; };
export const session = () => db.get('session');
export const signIn = async (email, password) => keep(await post('/auth/v1/token?grant_type=password', { email, password }));
export const signUp = async (email, password) => { const r = await post('/auth/v1/signup' + back, { email, password }); return r?.access_token ? keep(r) : null; }; // null = E-Mail muss bestätigt werden
export const forgot = email => post('/auth/v1/recover' + back, { email });
export const newPassword = (token, password) => post('/auth/v1/user', { password }, token, 'PUT');
export async function signOut() { const s = await session(); await db.set('session', null); if (s) await post('/auth/v1/logout?scope=local', {}, s.access).catch(() => {}); }
// Gültiges Zugangstoken. Nur ein Fenster erneuert gleichzeitig, sonst entwertet eines das andere.
const alone = fn => navigator.locks ? navigator.locks.request('kartenarchiv-sitzung', fn) : fn();
export const access = (stale = null) => alone(async () => {
  const s = await session(); if (!s) throw new Problem('Bitte melde dich an.', 'token');
  if (s.access !== stale && s.exp > Date.now() + 60000) return s.access;
  try { return (await keep(await post('/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh }))).access; }
  catch (e) { if (e.kind === 'offline') throw e; await db.set('session', null); throw new Problem('Deine Anmeldung ist abgelaufen. Bitte melde dich neu an.', 'token'); }
});
// Anfrage mit Anmeldung, bei 401 einmal mit frischem Token
export async function authed(path, o) {
  const token = await access();
  try { return await request(path, { ...o, token }); }
  catch (e) { if (e.status !== 401) throw e; return request(path, { ...o, token: await access(token) }); }
}
// Rückkehr aus einer E-Mail. Die Sitzung aus dem Link wird nie übernommen, damit niemand ein fremdes Konto unterschieben kann.
export function fromMail() {
  const q = new URLSearchParams(location.hash.slice(1)), type = q.get('type'), token = q.get('access_token');
  if (!token && !q.get('error')) return null;
  history.replaceState(null, '', location.pathname);
  return q.get('error') ? { type: 'error' } : { type, token };
}
