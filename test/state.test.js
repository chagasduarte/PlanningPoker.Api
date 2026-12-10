const test = require('node:test');
const assert = require('node:assert/strict');
const { games, getGame, dropIfEmpty, onlineCount } = require('../src/state');

test.beforeEach(() => games.clear());

test('getGame cria o estado inicial e reaproveita o existente', () => {
  const g = getGame('r1');
  assert.deepEqual(g, { users: [], isRevealed: false });
  assert.equal(getGame('r1'), g);
});

test('onlineCount é 0 para sala desconhecida e conta usuários', () => {
  assert.equal(onlineCount('x'), 0);
  getGame('x').users.push({ id: 1 }, { id: 2 });
  assert.equal(onlineCount('x'), 2);
});

test('dropIfEmpty remove só salas vazias', () => {
  getGame('vazia');
  getGame('cheia').users.push({ id: 1 });
  dropIfEmpty('vazia');
  dropIfEmpty('cheia');
  dropIfEmpty('inexistente');
  assert.equal(games.has('vazia'), false);
  assert.equal(games.has('cheia'), true);
});
