const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('./helpers');
const { logActivity, listActivity } = require('../src/activity');

test.beforeEach(() => pool.reset());

test('logActivity insere com metadata padrão', async () => {
  await logActivity(1, 'login');
  assert.deepEqual(pool.calls[0].params, [1, 'login', {}]);
});

test('logActivity engole erros do banco', async (t) => {
  t.mock.method(console, 'error', () => {});
  pool.handler = async () => { throw new Error('db fora'); };
  await assert.doesNotReject(logActivity(1, 'login'));
});

test('listActivity limita a 200 e repassa o usuário', async () => {
  pool.handler = async () => ({ rows: [{ id: 1 }] });
  assert.deepEqual(await listActivity(3, 1000), [{ id: 1 }]);
  assert.deepEqual(pool.calls[0].params, [3, 200]);
  await listActivity(3);
  assert.deepEqual(pool.calls[1].params, [3, 50]);
});
