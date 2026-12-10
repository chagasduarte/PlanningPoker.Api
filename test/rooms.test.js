const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { pool, listen } = require('./helpers');
const { createRoomsRouter, checkAccess } = require('../src/rooms');
const { games, getGame } = require('../src/state');

const USER = { id: 1, name: 'Ana' };
const auth = { Authorization: `Bearer ${jwt.sign({ sub: '1' }, 'test-secret')}`, 'Content-Type': 'application/json' };
const room = (o = {}) => ({
  id: 'r1', owner_id: 1, name: 'Sala', is_public: true, password_hash: null,
  created_at: '2026-01-01T00:00:00Z', owner_name: 'Ana', ...o,
});

let srv; let deleted = [];
test.before(async () => {
  srv = await listen((app) => app.use('/rooms', createRoomsRouter({ onDeleted: (id) => deleted.push(id) })));
});
test.after(() => srv.close());
test.beforeEach(() => {
  pool.reset(); games.clear(); deleted = [];
  pool.handler = async (sql) => (/FROM users WHERE/.test(sql) ? { rows: [USER] } : { rows: [] });
});

/** Handler que responde ao usuário e a consultas de sala com `rows`. */
const withRooms = (rows) => {
  pool.handler = async (sql) => {
    if (/FROM users WHERE/.test(sql)) return { rows: [USER] };
    if (/FROM rooms r JOIN/.test(sql)) return { rows };
    return { rows: [] };
  };
};
const call = (method, path, body) =>
  fetch(srv.url + path, { method, headers: auth, body: body && JSON.stringify(body) });

// ---------- checkAccess ----------
test('checkAccess: sala inexistente ou id inválido', async () => {
  assert.deepEqual(await checkAccess('x', USER, ''), { ok: false, error: 'not_found' });
  assert.deepEqual(await checkAccess(123, USER, ''), { ok: false, error: 'not_found' });
});

test('checkAccess: sala pública e dono entram sem senha', async () => {
  pool.handler = async () => ({ rows: [room()] });
  assert.equal((await checkAccess('r1', { id: 99 })).ok, true);
  pool.handler = async () => ({ rows: [room({ is_public: false, password_hash: 'x:y' })] });
  assert.equal((await checkAccess('r1', { id: 1 })).ok, true);
});

test('checkAccess: sala privada valida a senha (hash real via POST)', async () => {
  let hash;
  withRooms([room({ is_public: false })]);
  const orig = pool.handler;
  pool.handler = async (sql, params) => {
    if (/INSERT INTO rooms/.test(sql)) hash = params[4];
    return orig(sql, params);
  };
  await call('POST', '/rooms', { name: 'Priv', isPublic: false, password: 'segredo' });
  assert.match(hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);

  pool.handler = async () => ({ rows: [room({ is_public: false, owner_id: 2, password_hash: hash })] });
  assert.equal((await checkAccess('r1', { id: 1 }, 'segredo')).ok, true);
  assert.deepEqual(await checkAccess('r1', { id: 1 }, 'errada'), { ok: false, error: 'wrong_password' });
  assert.deepEqual(await checkAccess('r1', { id: 1 }, undefined), { ok: false, error: 'wrong_password' });
  assert.deepEqual(await checkAccess('r1', { id: 1 }, 123), { ok: false, error: 'wrong_password' });
});

// ---------- REST ----------
test('todas as rotas exigem autenticação', async () => {
  assert.equal((await fetch(`${srv.url}/rooms`)).status, 401);
});

test('GET / devolve salas públicas e do usuário, com online', async () => {
  getGame('r1').users.push({ id: 1 }, { id: 2 });
  withRooms([room()]);
  const body = await (await call('GET', '/rooms')).json();
  assert.equal(body.public.length, 1);
  assert.equal(body.mine.length, 1);
  assert.deepEqual(body.public[0], {
    id: 'r1', name: 'Sala', isPublic: true, ownerId: '1', ownerName: 'Ana',
    createdAt: '2026-01-01T00:00:00Z', online: 2,
  });
});

test('POST / valida nome e senha', async () => {
  for (const name of [undefined, '   ', 'x'.repeat(61), 42]) {
    const res = await call('POST', '/rooms', { name });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'invalid_name' });
  }
  for (const password of [undefined, 'abc', 'x'.repeat(101), 1234]) {
    const res = await call('POST', '/rooms', { name: 'S', isPublic: false, password });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'invalid_password' });
  }
});

test('POST / cria sala pública (padrão) sem hash e registra atividade', async () => {
  withRooms([room({ name: 'Nova' })]);
  const res = await call('POST', '/rooms', { name: '  Nova  ' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).name, 'Nova');
  const insert = pool.calls.find((c) => /INSERT INTO rooms/.test(c.sql));
  assert.equal(insert.params[2], 'Nova');
  assert.equal(insert.params[3], true);
  assert.equal(insert.params[4], null);
  assert.match(insert.params[0], /^[\w-]{8}$/);
  assert.ok(pool.calls.some((c) => c.params?.[1] === 'create_room'));
});

test('GET /:id devolve metadados sem expor hash e marca isOwner', async () => {
  withRooms([room({ is_public: false, password_hash: 'a:b' })]);
  const body = await (await call('GET', '/rooms/r1')).json();
  assert.equal(body.isOwner, true);
  assert.equal(JSON.stringify(body).includes('a:b'), false);
  withRooms([room({ owner_id: 2 })]);
  assert.equal((await (await call('GET', '/rooms/r1')).json()).isOwner, false);
});

test('GET /:id inexistente devolve 404', async () => {
  assert.equal((await call('GET', '/rooms/nada')).status, 404);
});

test('DELETE /:id: 404, 403 para não-dono e 204 para dono', async () => {
  assert.equal((await call('DELETE', '/rooms/nada')).status, 404);

  withRooms([room({ owner_id: 2 })]);
  assert.equal((await call('DELETE', '/rooms/r1')).status, 403);
  assert.equal(deleted.length, 0);

  withRooms([room()]);
  assert.equal((await call('DELETE', '/rooms/r1')).status, 204);
  assert.deepEqual(deleted, ['r1']);
  assert.ok(pool.calls.some((c) => /DELETE FROM rooms/.test(c.sql)));
  assert.ok(pool.calls.some((c) => c.params?.[1] === 'delete_room'));
});
