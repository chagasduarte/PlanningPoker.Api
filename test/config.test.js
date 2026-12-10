const test = require('node:test');
const assert = require('node:assert/strict');

const KEYS = ['DATABASE_URL', 'JWT_SECRET', 'PORT', 'API_URL', 'FRONTEND_URL', 'GOOGLE_CLIENT_ID', 'GITHUB_CLIENT_ID'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const modPath = require.resolve('../src/config');

function load(env) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  delete require.cache[modPath];
  return require('../src/config');
}
test.afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  delete require.cache[modPath];
});

test('lança erro quando DATABASE_URL ou JWT_SECRET faltam', () => {
  assert.throws(() => load({ JWT_SECRET: 's' }), /DATABASE_URL/);
  assert.throws(() => load({ DATABASE_URL: 'd' }), /JWT_SECRET/);
});

test('aplica valores padrão', () => {
  const c = load({ DATABASE_URL: 'd', JWT_SECRET: 's' });
  assert.equal(c.port, 3000);
  assert.equal(c.apiUrl, 'http://localhost:3000');
  assert.equal(c.frontendUrl, 'http://localhost:5173');
  assert.equal(c.oauth.google.clientId, undefined);
});

test('usa PORT, remove barra final das URLs e lê credenciais OAuth', () => {
  const c = load({
    DATABASE_URL: 'd', JWT_SECRET: 's', PORT: '4000',
    API_URL: 'https://api.x/', FRONTEND_URL: 'https://f.x/', GITHUB_CLIENT_ID: 'gh',
  });
  assert.equal(c.port, 4000);
  assert.equal(c.apiUrl, 'https://api.x');
  assert.equal(c.frontendUrl, 'https://f.x');
  assert.equal(c.oauth.github.clientId, 'gh');
});

test('apiUrl padrão acompanha PORT', () => {
  assert.equal(load({ DATABASE_URL: 'd', JWT_SECRET: 's', PORT: '8080' }).apiUrl, 'http://localhost:8080');
});
