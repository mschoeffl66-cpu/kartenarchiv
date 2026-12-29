// Kleine Oberflächen-Helfer, die alle Bereiche nutzen.
export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export const eur = v => v == null ? '–' : v.toLocaleString('de-AT', { style: 'currency', currency: 'EUR' });
export const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
export const opts = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${esc(k)}"${k === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');

let toastT;
export function toast(msg, label, fn) {
  const t = $('toast'); t.textContent = ''; t.append(Object.assign(document.createElement('span'), { textContent: msg }));
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { t.textContent = ''; fn(); }; t.append(b); }
  clearTimeout(toastT); toastT = setTimeout(() => t.textContent = '', label ? 7000 : 4500);
}

// Eigene, vereinfachte Farbsymbole (Sonne, Tropfen, Schädel, Flamme, Baum, Raute)
const GLYPH = {
  W: '<circle cx="12" cy="12" r="3.6"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M18 6l-2.1 2.1M8.1 15.9 6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  U: '<path d="M12 3.5c3 4.3 5.4 7.200 5.400 10.400a5.400 5.400 0 0 1-10.800 0C6.600 10.700 9 7.800 12 3.500z"/>',
  B: '<path fill-rule="evenodd" d="M12 4a7 7 0 0 0-4.500 12.300V19h2v-1.500h1.500V19h2v-1.500h1.500V19h2v-2.700A7 7 0 0 0 12 4zM9.200 10a1.800 1.800 0 1 1 0 3.600 1.800 1.800 0 0 1 0-3.600zm5.600 0a1.800 1.800 0 1 1 0 3.600 1.800 1.800 0 0 1 0-3.600z"/>',
  R: '<path d="M12.600 3.500c.6 3.300 5 5.300 5 10a5.600 5.600 0 0 1-11.200 0c0-2.300 1.200-3.700 2.200-5 .2 1.500.8 2.300 1.700 2.700-.2-3 .6-5.700 2.300-7.700z"/>',
  G: '<path d="M12 3.500a4 4 0 0 1 3.900 3.200 3.700 3.700 0 0 1-.9 7.300h-1.800v3.600l2 1.900H8.800l2-1.900V14H9a3.700 3.700 0 0 1-.9-7.300A4 4 0 0 1 12 3.500z"/>',
  C: '<path d="M12 4.500 17.500 12 12 19.500 6.500 12z"/>',
};
const COLOR = { W: 'Weiß', U: 'Blau', B: 'Schwarz', R: 'Rot', G: 'Grün', C: 'Farblos' };
export const pip = c => `<svg class="pip ${c}" viewBox="0 0 24 24" fill="currentColor" role="img" aria-label="${COLOR[c]}">${GLYPH[c]}</svg>`;
export const pips = list => `<span class="pips">${(['W', 'U', 'B', 'R', 'G'].filter(c => list?.includes(c)).map(pip).join('')) || pip('C')}</span>`;
export const frameOf = list => !list?.length ? 'fC' : list.length > 1 ? 'fM' : 'f' + (GLYPH[list[0]] ? list[0] : 'C');
export const rar = r => ['common', 'uncommon', 'rare', 'mythic'].includes(r) ? r : 'rare';
export const safeUrl = u => /^https:\/\/cards\.scryfall\.io\//.test(u ?? '') ? esc(u) : '';
export const pic = (u, cls = '', lazy = true) => safeUrl(u) ? `<img class="${cls}" src="${safeUrl(u)}" alt=""${lazy ? ' loading="lazy"' : ''}>` : `<span class="${cls} noimg"></span>`;

export function sheet(html) { const s = $('sheet'); s.innerHTML = html; if (!s.open) s.showModal(); s.scrollTop = 0; return s; }
// Fragt einen Text ab. Liefert null bei Abbruch.
export function ask(title, label, value = '', ok = 'Speichern', extra = '') {
  return new Promise(done => {
    const s = sheet(`<h2>${esc(title)}</h2><form class="one"><label>${esc(label)}<input name="text" type="text" maxlength="60" required autocomplete="off" value="${esc(value)}"></label>${extra}<div class="acts"><button class="main">${esc(ok)}</button><button type="button" data-x>Abbrechen</button></div></form>`);
    const f = s.querySelector('form');
    const cancel = () => { if (!s.contains(f) || !s.open) { s.removeEventListener('close', cancel); done(null); } };
    s.addEventListener('close', cancel);
    s.querySelector('[data-x]').onclick = () => s.close();
    f.onsubmit = e => { e.preventDefault(); const v = f.text.value.trim(); if (!v) return; s.removeEventListener('close', cancel); const data = Object.fromEntries(new FormData(f)); s.close(); done({ ...data, text: v }); };
    f.text.focus();
  });
}
