// Prepara o ambiente de teste: variáveis de ambiente e um `pool` falso no lugar de ./db,
// de modo que nenhum teste precise de um Postgres real.
process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = 'test-secret';
process.env.API_URL = 'http://api.test';
process.env.FRONTEND_URL = 'http://front.test';
process.env.GOOGLE_CLIENT_ID = 'gid';
process.env.GOOGLE_CLIENT_SECRET = 'gsecret';
delete process.env.GITHUB_CLIENT_ID;
delete process.env.GITHUB_CLIENT_SECRET;

const path = require('path');
const http = require('http');
const express = require('express');

const dbPath = require.resolve('../src/db');
const pool = {
  calls: [],
  handler: async () => ({ rows: [] }),
  async query(sql, params) {
    this.calls.push({ sql, params });
    return this.handler(sql, params);
  },
  reset() {
    this.calls = [];
    this.handler = async () => ({ rows: [] });
  },
};
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true, exports: { pool, migrate: async () => {} },
  children: [], paths: [], path: path.dirname(dbPath),
};

/** Sobe um app express em porta efêmera. Retorna { url, close }. */
async function listen(mount) {
  const app = express();
  mount(app);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }),
  };
}

module.exports = { pool, listen };
