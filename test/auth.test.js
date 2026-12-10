const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { pool, listen } = require('./helpers');
const { router, userFromToken, requireAuth } = require('../src/auth');

const token = (sub = '1', opts = {}) => jwt.sign({ sub }, 'test-secret', opts);
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const USER = { id: 1, name: 'Ana', email: 'a@x', avatar_url: 'av', provider: 'google' };

let srv;
test.before(async () => { srv = await listen((app) => app.use('/auth', router)); });
test.after(() => srv.close());
test.beforeEach(() => {
  pool.reset();
  pool.handler = async (sql) => (/FROM users/.test(sql) ? { rows: [USER] } : { rows: [] });
});

const get = (p, headers) => fetch(srv.url + p, { redirect: 'manual', headers });

test('userFromToken: token válido, inválido e usuário inexistente', async () => {
  assert.deepEqual(await userFromToken(token()), USER);
  assert.equal(await userFromToken('lixo'), null);
  assert.equal(await userFromToken(token('1', { expiresIn: -10 })), null);
  pool.handler = async () => ({ rows: [] });
  assert.equal(await userFromToken(token()), null);
});

test('requireAuth rejeita sem token e aceita com token', async () => {
  const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
  await requireAuth({ headers: {} }, res, () => assert.fail('não deveria chamar next'));
  assert.equal(res.code, 401);

  const req = { headers: { authorization: `Bearer ${token()}` } };
  let called = false;
  await requireAuth(req, res, () => { called = true; });
  assert.ok(called);
  assert.equal(req.user, USER);
});

test('GET /providers lista só provedores configurados', async () => {
  const res = await get('/auth/providers');
  assert.deepEqual(await res.json(), ['google']);
});

test('GET /:provider redireciona ao OAuth com state e cookie', async () => {
  const res = await get('/auth/google');
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(loc.searchParams.get('client_id'), 'gid');
  assert.equal(loc.searchParams.get('redirect_uri'), 'http://api.test/auth/google/callback');
  const state = loc.searchParams.get('state');
  assert.match(res.headers.get('set-cookie'), new RegExp(`oauth_state=${state}`));
  assert.match(res.headers.get('set-cookie'), /HttpOnly/);
});

test('GET /:provider desabilitado devolve 404', async () => {
  assert.equal((await get('/auth/github')).status, 404);
  assert.equal((await get('/auth/naoexiste')).status, 404);
});

test('callback: erros redirecionam ao frontend', async () => {
  const loc = async (p, h) => (await get(p, h)).headers.get('location');
  assert.equal(await loc('/auth/github/callback'), 'http://front.test/?authError=provider_disabled');
  assert.equal(await loc('/auth/google/callback?error=access_denied'), 'http://front.test/?authError=access_denied');
  assert.equal(await loc('/auth/google/callback?code=c&state=s'), 'http://front.test/?authError=invalid_state');
  assert.equal(
    await loc('/auth/google/callback?code=c&state=s', { Cookie: 'oauth_state=outro' }),
    'http://front.test/?authError=invalid_state',
  );
});

test('callback: fluxo feliz cria usuário, registra login e devolve JWT no fragmento', async (t) => {
  const fetchCalls = [];
  const realFetch = global.fetch;
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (String(url).startsWith(srv.url)) return realFetch(url, opts);
    fetchCalls.push(String(url));
    if (String(url).includes('oauth2.googleapis.com')) return Response.json({ access_token: 'at' });
    return Response.json({ sub: 'g1', name: 'Ana', email: 'a@x', picture: 'av' });
  });
  pool.handler = async (sql) => (/INSERT INTO users/.test(sql) ? { rows: [USER] } : { rows: [] });

  const res = await get('/auth/google/callback?code=c&state=abc', { Cookie: 'oauth_state=abc' });
  const loc = res.headers.get('location');
  assert.match(loc, /^http:\/\/front\.test\/login\/callback#token=/);
  const payload = jwt.verify(loc.split('#token=')[1], 'test-secret');
  assert.equal(payload.sub, '1');
  assert.equal(fetchCalls.length, 2);
  assert.ok(pool.calls.some((c) => /INSERT INTO activity_log/.test(c.sql) && c.params[1] === 'login'));
});

test('callback: falha na troca de código redireciona com oauth_failed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const realFetch = global.fetch;
  t.mock.method(global, 'fetch', async (url, opts) =>
    String(url).startsWith(srv.url) ? realFetch(url, opts) : Response.json({ error: 'bad_code' }));
  const res = await get('/auth/google/callback?code=c&state=abc', { Cookie: 'oauth_state=abc' });
  assert.equal(res.headers.get('location'), 'http://front.test/?authError=oauth_failed');
});

test('rotas /me exigem autenticação', async () => {
  assert.equal((await get('/auth/me/profile')).status, 401);
  assert.equal((await get('/auth/me/activity')).status, 401);
  assert.equal((await fetch(`${srv.url}/auth/logout`, { method: 'POST' })).status, 401);
});

test('GET /me/profile devolve o perfil público', async () => {
  const res = await get('/auth/me/profile', bearer(token()));
  assert.deepEqual(await res.json(), { id: '1', name: 'Ana', email: 'a@x', avatarUrl: 'av', provider: 'google' });
});

test('GET /me/activity respeita limit', async () => {
  pool.handler = async (sql) => (/FROM users/.test(sql) ? { rows: [USER] } : { rows: [{ id: 9, action: 'login' }] });
  const res = await get('/auth/me/activity?limit=10', bearer(token()));
  assert.deepEqual(await res.json(), [{ id: 9, action: 'login' }]);
  assert.deepEqual(pool.calls.at(-1).params, ['1', 10].map((v, i) => (i ? v : 1)));
});

test('POST /logout registra atividade e devolve 204', async () => {
  const res = await fetch(`${srv.url}/auth/logout`, { method: 'POST', headers: bearer(token()) });
  assert.equal(res.status, 204);
  assert.ok(pool.calls.some((c) => c.params?.[1] === 'logout'));
});
