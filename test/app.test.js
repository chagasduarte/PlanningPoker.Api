const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { io: connect } = require('socket.io-client');
const { pool } = require('./helpers');
const { createApp } = require('../src/app');
const { games } = require('../src/state');

const USERS = {
  1: { id: 1, name: 'Ana', avatar_url: 'a.png' },
  2: { id: 2, name: 'Bia', avatar_url: 'b.png' },
  3: { id: 3, name: 'Caio', avatar_url: null },
};
const tok = (id) => jwt.sign({ sub: String(id) }, 'test-secret');
let rooms;
const setRooms = (...rs) => { rooms = Object.fromEntries(rs.map((r) => [r.id, r])); };
const mkRoom = (o = {}) => ({
  id: 'sala', owner_id: 1, name: 'S', is_public: true, password_hash: null, created_at: 'x', owner_name: 'Ana', ...o,
});

let ctx; let url; let clients = [];
test.before(async (t) => {
  t.mock.method(console, 'log', () => {});
  ctx = createApp();
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${ctx.server.address().port}`;
});
test.after(async () => {
  ctx.io.close();
  ctx.server.closeAllConnections?.();
});
test.beforeEach(() => {
  pool.reset(); games.clear();
  setRooms(mkRoom());
  pool.handler = async (sql, params) => {
    if (/FROM users WHERE/.test(sql)) return { rows: USERS[params[0]] ? [USERS[params[0]]] : [] };
    if (/FROM rooms r JOIN users u ON u.id = r.owner_id WHERE r.id/.test(sql)) return { rows: rooms[params[0]] ? [rooms[params[0]]] : [] };
    if (/DELETE FROM rooms/.test(sql)) { delete rooms[params[0]]; return { rows: [] }; }
    return { rows: [] };
  };
});
test.afterEach(() => { clients.forEach((c) => c.close()); clients = []; });

const client = (id) => new Promise((resolve, reject) => {
  const c = connect(url, { auth: { token: tok(id) }, forceNew: true, reconnection: false });
  clients.push(c);
  c.once('connect', () => resolve(c));
  c.once('connect_error', reject);
});
const emit = (c, ev, data) => new Promise((r) => c.emit(ev, data, r));
const once = (c, ev) => new Promise((r) => c.once(ev, r));
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const logged = (action) => pool.calls.filter((c) => /INSERT INTO activity_log/.test(c.sql) && c.params[1] === action);

test('GET / devolve a página de status', async () => {
  const res = await fetch(url + '/');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Planning Poker API/);
});

test('CORS restringe a origem ao frontend', async () => {
  const res = await fetch(url + '/', { headers: { Origin: 'http://front.test' } });
  assert.equal(res.headers.get('access-control-allow-origin'), 'http://front.test');
});

test('socket sem token ou com token inválido é recusado', async () => {
  await assert.rejects(new Promise((res, rej) => {
    const c = connect(url, { forceNew: true, reconnection: false }); clients.push(c);
    c.once('connect', res); c.once('connect_error', rej);
  }), /unauthorized/);
  await assert.rejects(new Promise((res, rej) => {
    const c = connect(url, { auth: { token: 'x' }, forceNew: true, reconnection: false }); clients.push(c);
    c.once('connect', res); c.once('connect_error', rej);
  }), /unauthorized/);
});

test('join: sala inexistente, depois sucesso com userInfo/init/updateUsers', async () => {
  const c = await client(1);
  assert.deepEqual(await emit(c, 'join', { roomId: 'nada' }), { ok: false, error: 'not_found' });

  const info = once(c, 'userInfo'); const init = once(c, 'init'); const upd = once(c, 'updateUsers');
  assert.deepEqual(await emit(c, 'join', { roomId: 'sala' }), { ok: true });
  const user = await info;
  assert.equal(user.id, c.id);
  assert.equal(user.name, 'Ana');
  assert.equal(user.avatarUrl, 'a.png');
  assert.equal(user.role, 'voter');
  assert.equal(await init, false);
  assert.equal((await upd).length, 1);
  assert.equal(logged('join_room').length, 1);
});

test('join: papel observer é respeitado e papéis desconhecidos viram voter', async () => {
  const a = await client(1); const b = await client(2);
  const ia = once(a, 'userInfo'); const ib = once(b, 'userInfo');
  await emit(a, 'join', { roomId: 'sala', role: 'observer' });
  await emit(b, 'join', { roomId: 'sala', role: 'admin' });
  assert.equal((await ia).role, 'observer');
  assert.equal((await ib).role, 'voter');
});

test('join: não permite entrar duas vezes', async () => {
  const c = await client(1);
  await emit(c, 'join', { roomId: 'sala' });
  assert.deepEqual(await emit(c, 'join', { roomId: 'sala' }), { ok: false, error: 'already_joined' });
});

test('join: sem argumentos nem ack não derruba o servidor', async () => {
  const c = await client(1);
  c.emit('join');
  await tick();
  assert.deepEqual(await emit(c, 'join', { roomId: 'sala' }), { ok: true });
});

test('join: sala privada exige senha; dono entra sem ela', async () => {
  const { createRoomsRouter } = require('../src/rooms'); void createRoomsRouter;
  // hash real gerado pelo mesmo algoritmo do módulo, via scrypt
  const crypto = require('crypto');
  const salt = crypto.randomBytes(16);
  const hash = `${salt.toString('hex')}:${crypto.scryptSync('segredo', salt, 64).toString('hex')}`;
  setRooms(mkRoom({ is_public: false, password_hash: hash }));

  const guest = await client(2);
  assert.deepEqual(await emit(guest, 'join', { roomId: 'sala', password: 'errada' }), { ok: false, error: 'wrong_password' });
  assert.deepEqual(await emit(guest, 'join', { roomId: 'sala', password: 'segredo' }), { ok: true });
  const owner = await client(1);
  assert.deepEqual(await emit(owner, 'join', { roomId: 'sala' }), { ok: true });
});

test('join: erro de banco no checkAccess devolve server_error', async (t) => {
  t.mock.method(console, 'error', () => {});
  const c = await client(1);
  const base = pool.handler;
  pool.handler = async (sql, params) => {
    if (/FROM rooms r JOIN/.test(sql)) throw new Error('boom');
    return base(sql, params);
  };
  assert.deepEqual(await emit(c, 'join', { roomId: 'sala' }), { ok: false, error: 'server_error' });
});

test('join: desconexão durante a consulta não deixa usuário fantasma', async () => {
  const c = await client(1);
  const base = pool.handler;
  pool.handler = async (sql, params) => {
    if (/FROM rooms r JOIN/.test(sql)) await tick(80);
    return base(sql, params);
  };
  c.emit('join', { roomId: 'sala' });
  await tick(20);
  c.close();
  await tick(150);
  assert.equal(games.has('sala') && games.get('sala').users.length, false);
});

test('join: duas entradas simultâneas no mesmo socket resultam em um só usuário', async () => {
  const c = await client(1);
  c.emit('join', { roomId: 'sala' });
  c.emit('join', { roomId: 'sala' });
  await tick(150);
  assert.equal(games.get('sala').users.length, 1);
});

test('vote: voter vota, observer e quem está fora da sala são ignorados', async () => {
  const voter = await client(1); const obs = await client(2); const out = await client(3);
  await emit(voter, 'join', { roomId: 'sala' });
  await emit(obs, 'join', { roomId: 'sala', role: 'observer' });

  voter.emit('vote', { card: '5' });
  obs.emit('vote', { card: '8' });
  out.emit('vote', { card: '3' });
  voter.emit('vote', { card: 13 });   // tipo inválido
  voter.emit('vote');                 // sem payload
  await tick();

  const users = games.get('sala').users;
  assert.equal(users.find((u) => u.id === voter.id).card, '5');
  assert.equal(users.find((u) => u.id === obs.id).card, undefined);
  assert.equal(logged('vote').length, 1);
  assert.equal(logged('vote')[0].params[2].card, '5');
});

test('vote: todos da sala recebem updateUsers e outra sala não', async () => {
  setRooms(mkRoom(), mkRoom({ id: 'outra' }));
  const a = await client(1); const b = await client(2); const c = await client(3);
  await emit(a, 'join', { roomId: 'sala' });
  await emit(b, 'join', { roomId: 'sala' });
  await emit(c, 'join', { roomId: 'outra' });
  let leaked = false; c.on('updateUsers', () => { leaked = true; });
  const got = once(b, 'updateUsers');
  a.emit('vote', { card: '2' });
  assert.equal((await got).find((u) => u.id === a.id).card, '2');
  await tick();
  assert.equal(leaked, false);
});

test('reveal define isRevealed, notifica a sala e novos entrantes recebem init=true', async () => {
  const a = await client(1);
  await emit(a, 'join', { roomId: 'sala' });
  const ev = once(a, 'revealCards');
  a.emit('reveal');
  await ev;
  assert.equal(games.get('sala').isRevealed, true);
  assert.equal(logged('reveal').length, 1);

  const b = await client(2);
  const init = once(b, 'init');
  await emit(b, 'join', { roomId: 'sala' });
  assert.equal(await init, true);
});

test('reset limpa cartas, esconde e notifica', async () => {
  const a = await client(1);
  await emit(a, 'join', { roomId: 'sala' });
  a.emit('vote', { card: '5' });
  a.emit('reveal');
  await tick();
  const upd = once(a, 'updateUsers'); const rst = once(a, 'resetCards');
  a.emit('reset');
  const users = await upd; await rst;
  assert.equal(users[0].card, undefined);
  assert.equal(games.get('sala').isRevealed, false);
  assert.equal(logged('reset').length, 1);
});

test('reveal/reset/throwBall fora de uma sala são ignorados', async () => {
  const a = await client(1);
  a.emit('reveal'); a.emit('reset'); a.emit('throwBall', { x: 1 });
  await tick();
  assert.equal(games.size, 0);
  assert.equal(logged('reveal').length + logged('reset').length + logged('throw_ball').length, 0);
});

test('throwBall é retransmitido para a sala', async () => {
  const a = await client(1); const b = await client(2);
  await emit(a, 'join', { roomId: 'sala' });
  await emit(b, 'join', { roomId: 'sala' });
  const got = once(b, 'throwBalls');
  a.emit('throwBall', { from: 'a', to: 'b' });
  assert.deepEqual(await got, { from: 'a', to: 'b' });
  assert.equal(logged('throw_ball').length, 1);
});

test('leave remove o usuário, avisa a sala e descarta a partida vazia', async () => {
  const a = await client(1); const b = await client(2);
  await emit(a, 'join', { roomId: 'sala' });
  await emit(b, 'join', { roomId: 'sala' });
  const upd = once(b, 'updateUsers');
  a.emit('leave');
  assert.deepEqual((await upd).map((u) => u.id), [b.id]);
  assert.equal(logged('leave_room').length, 1);

  b.emit('leave');
  await tick();
  assert.equal(games.has('sala'), false);
  // pode entrar de novo após sair
  assert.deepEqual(await emit(a, 'join', { roomId: 'sala' }), { ok: true });
});

test('leave fora de sala é ignorado', async () => {
  const a = await client(1);
  a.emit('leave');
  await tick();
  assert.equal(logged('leave_room').length, 0);
});

test('disconnect remove o usuário da sala', async () => {
  const a = await client(1); const b = await client(2);
  await emit(a, 'join', { roomId: 'sala' });
  await emit(b, 'join', { roomId: 'sala' });
  const upd = once(b, 'updateUsers');
  a.close();
  assert.deepEqual((await upd).map((u) => u.id), [b.id]);
});

test('DELETE /rooms/:id emite roomClosed, tira todos da sala e apaga a partida', async () => {
  const a = await client(1); const b = await client(2);
  await emit(a, 'join', { roomId: 'sala' });
  await emit(b, 'join', { roomId: 'sala' });
  const closed = Promise.all([once(a, 'roomClosed'), once(b, 'roomClosed')]);
  const res = await fetch(`${url}/rooms/sala`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok(1)}` } });
  assert.equal(res.status, 204);
  await closed;
  await tick();
  assert.equal(games.has('sala'), false);
  // quem estava na sala pode entrar em outra: roomId foi limpo
  setRooms(mkRoom({ id: 'nova' }));
  assert.deepEqual(await emit(b, 'join', { roomId: 'nova' }), { ok: true });
});
