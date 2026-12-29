import test from 'node:test'; import assert from 'node:assert/strict';
import { parseList, problems, ownership, toList, grouped, curve } from '../app/js/deckrules.js';
const C = (name, o = {}) => ({ oracle: name, name, qty: 1, board: 'main', type: 'Instant', colors: ['R'], cmc: 1, legal: { modern: 'legal', commander: 'legal' }, ...o });
test('Decklisten lesen', () => {
  assert.deepEqual(parseList('Commander\n1 Queen Marchesa (CN2) 78\n\nDeck\n4x Lightning Bolt\nFire // Ice\n// Notiz\nSB: 2 Opt\nSideboard:\n3 Duress\nMaybeboard\n1 X').map(x => [x.qty, x.name, x.set, x.nr, x.board]),
    [[1, 'Queen Marchesa', 'cn2', '78', 'commander'], [4, 'Lightning Bolt', null, null, 'main'], [1, 'Fire // Ice', null, null, 'main'], [2, 'Opt', null, null, 'side'], [3, 'Duress', null, null, 'side']]);
  assert.equal(parseList('1 Commander\'s Sphere')[0].name, "Commander's Sphere");
  assert.equal(parseList('1 Erase (Not the Urza\'s Legacy One)')[0].name, "Erase (Not the Urza's Legacy One)");
});
test('Regeln', () => {
  const d = { format: 'modern', cards: [C('Bolt', { qty: 4 }), C('Bolt', { board: 'side' }), C('Mountain', { qty: 55, any: true, type: 'Basic Land — Mountain' })] };
  assert.deepEqual(problems(d), ['Noch 1 bis 60', 'Zu oft enthalten: Bolt']);
  const e = { format: 'commander', cards: [C('Cmd', { board: 'commander', colors: ['R'] }), C('Swords', { colors: ['W'] }), C('Mountain', { qty: 98, any: true })] };
  assert.deepEqual(problems(e), ['Falsche Farbidentität: Swords']);
  assert.deepEqual(problems({ format: 'modern', cards: [C('Ban', { qty: 60, any: true, legal: { modern: 'banned' } })] }), ['Gebannt: Ban']);
});
test('Besitz, Kurve, Gruppen, Export', () => {
  const d = { format: 'modern', cards: [C('Bolt', { qty: 3 }), C('Bolt', { qty: 2, board: 'side' }), C('Arbor', { type: 'Land Creature — Dryad', cmc: 0 }), C('Big', { cmc: 9, type: 'Artifact Creature' })] };
  const o = ownership(d, new Map([['Bolt', 4]]));
  assert.equal(o.have, 4); assert.equal(o.need, 7); assert.equal(toList(d, o.miss), '1 Arbor\n1 Big\n1 Bolt');
  assert.equal(ownership({ cards: [C('Mountain', { qty: 9, type: 'Basic Land — Mountain' })] }, new Map()).have, 9);
  assert.deepEqual(curve(d), [0, 3, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(grouped(d.cards).map(g => g.name), ['Kreaturen', 'Spontanzauber', 'Länder', 'Sideboard']);
  assert.match(toList(d), /^Deck\n3 Bolt\n1 Arbor\n1 Big\n\nSideboard\n2 Bolt$/);
});
