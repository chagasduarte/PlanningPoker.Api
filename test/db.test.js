const test = require('node:test');
const assert = require('node:assert/strict');

// Substitui `pg` para capturar a configuração do Pool e as queries.
const pgPath = require.resolve('pg');
const created = [];
class FakePool {
  constructor(opts) { this.opts = opts; this.queries = []; created.push(this); }
  async query(sql) { this.queries.push(sql); }
}
require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: { Pool: FakePool }, children: [], paths: [] };

const dbPath = require.resolve('../src/db');
const cfgPath = require.resolve('../src/config');
function load(url, ssl) {
  process.env.DATABASE_URL = url;
  process.env.JWT_SECRET = 's';
  if (ssl === undefined) delete process.env.DATABASE_SSL; else process.env.DATABASE_SSL = ssl;
  delete require.cache[dbPath]; delete require.cache[cfgPath];
  return require('../src/db');
}
test.after(() => { delete require.cache[dbPath]; delete require.cache[cfgPath]; delete require.cache[pgPath]; });

test('SSL desligado para localhost/127.0.0.1 e com DATABASE_SSL=false', () => {
  load('postgres://u@localhost/db');
  assert.equal(created.at(-1).opts.ssl, false);
  load('postgres://u@127.0.0.1/db');
  assert.equal(created.at(-1).opts.ssl, false);
  load('postgres://u@remoto.com/db', 'false');
  assert.equal(created.at(-1).opts.ssl, false);
});

test('SSL ligado para hosts remotos', () => {
  load('postgres://u@remoto.com/db');
  assert.deepEqual(created.at(-1).opts.ssl, { rejectUnauthorized: false });
  assert.equal(created.at(-1).opts.connectionString, 'postgres://u@remoto.com/db');
});

test('migrate cria todas as tabelas e índices', async () => {
  const { pool, migrate } = load('postgres://u@localhost/db');
  await migrate();
  const sql = pool.queries.join('\n');
  for (const t of ['users', 'activity_log', 'rooms']) assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}`));
  assert.match(sql, /rooms_owner_idx/);
  assert.match(sql, /activity_log_user_idx/);
});
