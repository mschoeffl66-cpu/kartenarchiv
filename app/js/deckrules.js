// Reine Deck-Logik ohne Oberfläche: Einteilung, Regelprüfung, Listen lesen und schreiben.
const GROUPS = [['Länder', /\bLand\b/], ['Kreaturen', /\bCreature\b/], ['Planeswalker', /\bPlaneswalker\b/], ['Schlachten', /\bBattle\b/], ['Spontanzauber', /\bInstant\b/], ['Hexereien', /\bSorcery\b/], ['Artefakte', /\bArtifact\b/], ['Verzauberungen', /\bEnchantment\b/]];
const ORDER = ['Commander', 'Kreaturen', 'Planeswalker', 'Schlachten', 'Spontanzauber', 'Hexereien', 'Artefakte', 'Verzauberungen', 'Sonstige', 'Länder', 'Sideboard'];
export const isLand = c => /\bLand\b/.test((c.type ?? '').split(' // ')[0]);
export function group(c) {
  if (c.board === 'commander') return 'Commander';
  if (c.board === 'side') return 'Sideboard';
  return GROUPS.find(g => g[1].test((c.type ?? '').split(' // ')[0]))?.[0] ?? 'Sonstige';
}
export function grouped(cards) {
  const m = new Map(ORDER.map(g => [g, []]));
  for (const c of cards) m.get(group(c)).push(c);
  return [...m].filter(g => g[1].length).map(([name, list]) => ({ name, list: list.sort((a, b) => a.cmc - b.cmc || a.name.localeCompare(b.name)), n: count(list) }));
}
export const count = l => l.reduce((s, c) => s + c.qty, 0);
export const mainCount = d => count(d.cards.filter(c => c.board !== 'side'));
export const target = d => d.format === 'commander' ? 100 : 60;
export const limit = (d, c) => c.any ? Infinity : d.format === 'commander' ? 1 : 4;
export function curve(d) {
  const out = Array(8).fill(0);
  for (const c of d.cards) if (c.board !== 'side' && !isLand(c)) out[Math.min(7, Math.floor(c.cmc || 0))] += c.qty;
  return out;
}
export function ownership(d, owned) { // owned: Map oracle -> Anzahl in der Sammlung
  const left = new Map(owned), miss = new Map(); let have = 0;
  for (const c of d.cards) {
    if (/^Basic /.test(c.type ?? '')) { have += c.qty; continue; } // Standardländer gelten als vorhanden
    const h = Math.min(c.qty, left.get(c.oracle) ?? 0); left.set(c.oracle, (left.get(c.oracle) ?? 0) - h); have += h;
    if (h < c.qty) miss.set(c, c.qty - h);
  }
  return { have, need: count(d.cards), miss };
}
export function problems(d) {
  const out = [], n = mainCount(d), names = l => l.slice(0, 3).join(', ') + (l.length > 3 ? ` und ${l.length - 3} weitere` : '');
  const by = new Map(); for (const c of d.cards) { const e = by.get(c.oracle) ?? { c, n: 0 }; e.n += c.qty; by.set(c.oracle, e); }
  if (d.format === 'free' || !d.cards.length) return out;
  if (d.format === 'commander') {
    const cmd = d.cards.filter(c => c.board === 'commander'), k = count(cmd);
    if (!k) out.push('Noch kein Commander gewählt'); else if (k > 2) out.push('Mehr als zwei Commander');
    if (n > 100) out.push(`${n - 100} zu viel (genau 100 erlaubt)`); else if (n < 100) out.push(`Noch ${100 - n} bis 100`);
    if (k) { const id = new Set(cmd.flatMap(c => c.colors)), bad = d.cards.filter(c => c.colors.some(x => !id.has(x))); if (bad.length) out.push(`Falsche Farbidentität: ${names(bad.map(c => c.name))}`); }
  } else {
    if (n < 60) out.push(`Noch ${60 - n} bis 60`);
    const s = count(d.cards.filter(c => c.board === 'side')); if (s > 15) out.push(`Sideboard: ${s} statt höchstens 15`);
  }
  const over = [...by.values()].filter(e => e.n > limit(d, e.c)); if (over.length) out.push(`Zu oft enthalten: ${names(over.map(e => e.c.name))}`);
  const st = s => [...by.values()].filter(e => e.c.legal?.[d.format] === s);
  const ban = st('banned'), not = st('not_legal'), res = st('restricted').filter(e => e.n > 1);
  if (ban.length) out.push(`Gebannt: ${names(ban.map(e => e.c.name))}`);
  if (not.length) out.push(`Nicht legal: ${names(not.map(e => e.c.name))}`);
  if (res.length) out.push(`Nur einmal erlaubt: ${names(res.map(e => e.c.name))}`);
  return out;
}
export function parseList(text) {
  const out = []; let board = 'main';
  for (const raw of text.split(/\r?\n/)) {
    let l = raw.trim(); if (!l || /^(\/\/|#)/.test(l)) continue;
    const h = l.replace(/[:(].*$/, '').trim().toLowerCase();
    if (!/^\d/.test(l) && /^(commander|kommandeur)$/.test(h)) { board = 'commander'; continue; }
    if (!/^\d/.test(l) && /^(deck|main|mainboard|hauptdeck)$/.test(h)) { board = 'main'; continue; }
    if (!/^\d/.test(l) && /^(sideboard|side)$/.test(h)) { board = 'side'; continue; }
    if (!/^\d/.test(l) && /^(about|name|maybeboard|companion|tokens)\b/i.test(l)) { if (/^maybe|^tok/i.test(l)) board = null; continue; }
    if (!board) continue;
    let b = board; if (/^SB:\s*/i.test(l)) { b = 'side'; l = l.replace(/^SB:\s*/i, ''); }
    const m = l.match(/^(?:(\d{1,3})\s*x?\s+)?(.+?)(?:\s+[([]([A-Za-z0-9]{2,6})[)\]](?:\s+([\w★†-]+))?)?(?:\s+\*[FE]\*)?$/);
    if (m && /\p{L}/u.test(m[2])) out.push({ qty: Math.max(1, +(m[1] ?? 1)), name: m[2].trim(), set: m[3]?.toLowerCase() ?? null, nr: m[3] ? m[4] ?? null : null, board: b });
  }
  return out;
}
export function toList(d, only) { // only: Map Karte -> Anzahl (z. B. nur fehlende)
  const line = c => `${only ? only.get(c) : c.qty} ${c.name}`, pick = b => d.cards.filter(c => c.board === b && (!only || only.has(c))).map(line);
  if (only) return ['commander', 'main', 'side'].flatMap(pick).join('\n');
  return [['Commander', pick('commander')], ['Deck', pick('main')], ['Sideboard', pick('side')]].filter(x => x[1].length).map(([h, l]) => [h, ...l].join('\n')).join('\n\n');
}
