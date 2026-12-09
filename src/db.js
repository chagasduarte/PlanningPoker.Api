const { Pool } = require('pg');
const { databaseUrl } = require('./config');

const pool = new Pool({
  connectionString: databaseUrl,
  // Postgres gerenciado (Render etc.) exige SSL; local/Docker não (DATABASE_SSL=false).
  ssl: process.env.DATABASE_SSL === 'false' || /localhost|127\.0\.0\.1/.test(databaseUrl)
    ? false
    : { rejectUnauthorized: false },
});

async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id           BIGSERIAL PRIMARY KEY,
      provider     TEXT NOT NULL,
      provider_id  TEXT NOT NULL,
      name         TEXT NOT NULL,
      email        TEXT,
      avatar_url   TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_login_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (provider, provider_id)
    );
    CREATE TABLE IF NOT EXISTS activity_log (
      id         BIGSERIAL PRIMARY KEY,
      user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      action     TEXT NOT NULL,
      metadata   JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS rooms (
      id            TEXT PRIMARY KEY,
      owner_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name          TEXT NOT NULL,
      is_public     BOOLEAN NOT NULL,
      password_hash TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (is_public OR password_hash IS NOT NULL)
    );
    CREATE INDEX IF NOT EXISTS rooms_owner_idx ON rooms (owner_id);
    CREATE INDEX IF NOT EXISTS activity_log_user_idx ON activity_log (user_id, created_at DESC);
  `);
}

module.exports = { pool, migrate };
