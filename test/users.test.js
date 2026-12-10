const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('./helpers');
const { upsertUser, findUser, publicUser } = require('../src/users');

test.beforeEach(() => pool.reset());

test('upsertUser faz upsert e devolve a linha', async () => {
  pool.handler = async () => ({ rows: [{ id: 1, name: 'Ana' }] });
  const u = await upsertUser({ provider: 'google', providerId: 'g1', name: 'Ana', email: 'a@x.com', avatarUrl: 'u' });
  assert.deepEqual(u, { id: 1, name: 'Ana' });
  assert.match(pool.calls[0].sql, /ON CONFLICT \(provider, provider_id\)/);
  assert.deepEqual(pool.calls[0].params, ['google', 'g1', 'Ana', 'a@x.com', 'u']);
});

test('findUser devolve o usuário ou null', async () => {
  pool.handler = async () => ({ rows: [{ id: 7 }] });
  assert.deepEqual(await findUser(7), { id: 7 });
  pool.handler = async () => ({ rows: [] });
  assert.equal(await findUser(8), null);
});

test('publicUser expõe só campos públicos e id como string', () => {
  const out = publicUser({ id: 5, name: 'Ana', email: 'a@x', avatar_url: 'av', provider: 'github', secret: 'no' });
  assert.deepEqual(out, { id: '5', name: 'Ana', email: 'a@x', avatarUrl: 'av', provider: 'github' });
});
