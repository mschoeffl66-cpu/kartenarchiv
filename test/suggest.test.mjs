import test from 'node:test'; import assert from 'node:assert/strict';
import { rank, details } from '../app/js/suggest.js';
const data = { c: [['Bolt', 100, 0, 'R', 'a'], ['Mountain', 5, 2, 'R', 'b'], ['Counter', 200, 0, 'U', 'c'], ['Cmd', 300, 0, 'R', 'd']],
  d: [['modern', 0, 'A', '', '', '', 1, 2, [0, 4, 1, 20], [0, 1], []], ['modern', 0, 'A2', '', '', '', 1, 2, [0, 4, 2, 4], [], []], ['legacy', 0, 'B', '', '', '', 2, 1, [2, 4], [], []], ['commander', 1, 'C', '', '', '', 3, 0, [0, 1], [], [3, 1]]] };
const own = new Map([['Bolt', 3]]);
test('Rangliste', () => {
  const r = rank(data, own); assert.equal(r.checked, 4); assert.deepEqual(r.list.map(x => [x.d[2], x.own, x.need, x.cost]), [['A', 3, 4, 1], ['C', 1, 2, 3]]);
  assert.deepEqual(rank(data, own, { budget: 2 }).list.map(x => x.d[2]), ['A']);
  assert.deepEqual(rank(data, own, { colors: ['U'] }).list, []);
  assert.deepEqual(rank(data, own, { format: 'commander', kind: '1' }).list.map(x => x.d[2]), ['C']);
});
test('Details zählen Hauptdeck vor Sideboard', () => {
  assert.deepEqual(details(data, data.d[0], own).map(x => [x.name, x.board, x.have, x.miss]), [['Bolt', 'main', 3, 1], ['Mountain', 'main', 20, 0], ['Bolt', 'side', 0, 1]]);
});
