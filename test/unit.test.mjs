import test from 'node:test'; import assert from 'node:assert/strict';
import { NameIndex, parseFooter, bestSimilarity, pickPrint } from '../app/js/match.js';
import { toCSV, parseCSV, fromRow } from '../app/js/csv.js';
const S = new Set(['c16', 'cn2', 'blb', 'rtr', 'm10', '10e']);
test('Fußzeilen aus echter OCR', () => {
  assert.deepEqual(parseFooter('143/351 R @\nC16 « EN % TITUS LUNTER\n', S), { number: '143', total: 351, set: 'c16', lang: 'en' });
  assert.deepEqual(parseFooter('HE ,\n078/221 M €\nCN2 « EN > KIERAN YANNER\n', S), { number: '78', total: 221, set: 'cn2', lang: 'en' });
  assert.deepEqual(parseFooter('R 0143\nBLB • DE Artist', S), { number: '143', total: null, set: 'blb', lang: 'de' });
  assert.equal(parseFooter('Ms 2012 Wizards of the Coast 174/274 :', S).number, '174');
  assert.equal(parseFooter('™ & © 2016 Wizards of the Coast', S).number, null);
  assert.equal(parseFooter('143/351 R\nCl6 • EN', S).set, null); // Kleinbuchstaben werden nicht geraten
  assert.equal(parseFooter('143/351 R\nCI6 • EN', S).set, 'c16');
});
test('Namen trotz OCR-Fehlern', () => {
  const ix = new NameIndex(['Jarad, Golgari Lich Lord', 'Burgeoning', 'Queen Marchesa', 'Opt', 'Fire // Ice']);
  assert.equal(ix.match(['(arad, Golgari Lich Lord @&&4']).name, 'Jarad, Golgari Lich Lord');
  assert.equal(ix.match(['( Queen Marchesa WER']).name, 'Queen Marchesa');
  assert.ok(ix.match(['SAE TY Sr WE N']).score < .78);
  assert.ok(bestSimilarity('Blitzschlag R', 'Blitzschlag') > .9);
  assert.equal(ix.suggest('ice')[0], 'Fire // Ice');
});
test('CSV hin und zurück', () => {
  const c = { name: 'Jarad, "Lord"', set: 'rtr', setName: 'Return', nr: '174', finish: 'foil', rarity: 'mythic', qty: 2, id: 'x', buy: 1.5, cond: 'EX', lang: 'de', folder: 'A' };
  const r = fromRow(parseCSV('\uFEFF' + toCSV([c], () => 3))[0]);
  assert.deepEqual(r, { id: 'x', set: 'rtr', nr: '174', name: 'Jarad, "Lord"', finish: 'foil', qty: 2, cond: 'EX', lang: 'de', buy: 1.5, folder: 'A' });
});
test('Edition aus der Fußzeile', () => {
  const P = [['pd2', '17'], ['2x2', '117'], ['m10', '146'], ['sld', '83'], ['sld', '901']].map(([set, collector_number]) => ({ set, collector_number })), size = c => ({ pd2: 34, '2x2': 331, m10: 249 })[c];
  const t = f => { const r = pickPrint(P, { number: null, total: null, set: null, ...f }, size); return [r.card?.set ?? null, r.card?.collector_number ?? null, r.exact]; };
  assert.deepEqual(t({ number: '17', total: 331, set: '2x2' }), ['2x2', '117', true]); // verlorene Ziffer
  assert.deepEqual(t({ number: '17', total: 331 }), [null, null, false]);
  assert.deepEqual(t({ number: '146', total: 249 }), ['m10', '146', true]);
  assert.deepEqual(t({ number: '146' }), ['m10', '146', false]);
  assert.deepEqual(t({ number: '83', set: 'sld' }), ['sld', '83', true]);
  assert.deepEqual(t({ number: '1', set: 'sld' }), ['sld', '901', false]);
  assert.deepEqual(t({ number: '146', set: 'blb' }), [null, null, false]);
});
