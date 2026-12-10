const test = require('node:test');
const assert = require('node:assert/strict');
const { pool, listen } = require('./helpers');
// Habilita o GitHub antes de carregar src/auth (helpers remove essas variáveis).
process.env.GITHUB_CLIENT_ID = 'ghid';
process.env.GITHUB_CLIENT_SECRET = 'ghsecret';
const { router } = require('../src/auth');

const USER = { id: 1, name: 'Ana' };
let srv; let realFetch; let remote;
test.before(async () => { srv = await listen((app) => app.use('/auth', router)); realFetch = global.fetch; });
test.after(() => srv.close());
test.beforeEach((t) => {
  pool.reset();
  pool.handler = async (sql) => (/INSERT INTO users/.test(sql) ? { rows: [USER] } : { rows: [] });
  t.mock.method(console, 'error', () => {});
  remote = [];
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (String(url).startsWith(srv.url)) return realFetch(url, opts);
    remote.push({ url: String(url), opts });
    return routes(String(url), opts);
  });
});
let routes;

const callback = (provider) =>
  realFetch(`${srv.url}/auth/${provider}/callback?code=c&state=s`, { redirect: 'manual', headers: { Cookie: 'oauth_state=s' } });
const upsertParams = () => pool.calls.find((c) => /INSERT INTO users/.test(c.sql))?.params;

test('/providers lista google e github quando ambos configurados', async () => {
  assert.deepEqual(await (await realFetch(`${srv.url}/auth/providers`)).json(), ['google', 'github']);
});

test('GET /github redireciona para o GitHub com o escopo correto', async () => {
  const res = await realFetch(`${srv.url}/auth/github`, { redirect: 'manual' });
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(loc.searchParams.get('scope'), 'read:user user:email');
  assert.equal(loc.searchParams.get('client_id'), 'ghid');
});

test('github: usa o e-mail do perfil quando público', async () => {
  routes = (url) => url.includes('login/oauth/access_token') ? Response.json({ access_token: 'at' })
    : Response.json({ id: 42, name: 'Ana', login: 'ana', email: 'pub@x', avatar_url: 'av' });
  const res = await callback('github');
  assert.match(res.headers.get('location'), /login\/callback#token=/);
  assert.deepEqual(upsertParams(), ['github', '42', 'Ana', 'pub@x', 'av']);
  assert.equal(remote.length, 2); // não consulta /user/emails
  assert.equal(remote[1].opts.headers['User-Agent'], 'planning-poker');
});

test('github: e-mail privado busca o principal verificado e usa login se não houver nome', async () => {
  routes = (url) => {
    if (url.includes('access_token')) return Response.json({ access_token: 'at' });
    if (url.endsWith('/user/emails')) return Response.json([
      { email: 'naoverif@x', primary: true, verified: false },
      { email: 'sec@x', primary: false, verified: true },
      { email: 'prim@x', primary: true, verified: true },
    ]);
    return Response.json({ id: 7, name: null, login: 'ana', email: null, avatar_url: 'av' });
  };
  await callback('github');
  assert.deepEqual(upsertParams(), ['github', '7', 'ana', 'prim@x', 'av']);
});

test('github: sem e-mail verificado ou /user/emails falhando resulta em email null', async () => {
  const base = (url) => url.includes('access_token') ? Response.json({ access_token: 'at' }) : null;
  routes = (url) => base(url) || (url.endsWith('/user/emails')
    ? Response.json([{ email: 'x@x', primary: true, verified: false }])
    : Response.json({ id: 1, login: 'a', email: null }));
  await callback('github');
  assert.equal(upsertParams()[3], null);

  pool.reset();
  pool.handler = async (sql) => (/INSERT INTO users/.test(sql) ? { rows: [USER] } : { rows: [] });
  routes = (url) => base(url) || (url.endsWith('/user/emails')
    ? new Response('x', { status: 500 })
    : Response.json({ id: 1, login: 'a', email: null }));
  const res = await callback('github');
  assert.match(res.headers.get('location'), /#token=/);
  assert.equal(upsertParams()[3], null);
});

test('github: falha ao obter perfil redireciona com oauth_failed', async () => {
  routes = (url) => url.includes('access_token') ? Response.json({ access_token: 'at' }) : new Response('x', { status: 401 });
  const res = await callback('github');
  assert.equal(res.headers.get('location'), 'http://front.test/?authError=oauth_failed');
});

test('google: falha ao obter perfil redireciona com oauth_failed', async () => {
  routes = (url) => url.includes('googleapis.com/token') ? Response.json({ access_token: 'at' }) : new Response('x', { status: 500 });
  const res = await callback('google');
  assert.equal(res.headers.get('location'), 'http://front.test/?authError=oauth_failed');
});

test('google: usa e-mail como nome quando o perfil não tem nome', async () => {
  routes = (url) => url.includes('googleapis.com/token') ? Response.json({ access_token: 'at' })
    : Response.json({ sub: 'g9', email: 'only@x', picture: 'p' });
  await callback('google');
  assert.deepEqual(upsertParams(), ['google', 'g9', 'only@x', 'only@x', 'p']);
});

test('callback envia as credenciais e o redirect_uri corretos na troca de código', async () => {
  routes = () => Response.json({});
  await callback('github');
  const body = remote[0].opts.body;
  assert.equal(body.get('client_id'), 'ghid');
  assert.equal(body.get('client_secret'), 'ghsecret');
  assert.equal(body.get('redirect_uri'), 'http://api.test/auth/github/callback');
  assert.equal(body.get('code'), 'c');
});
