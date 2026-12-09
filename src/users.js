const { pool } = require('./db');

async function upsertUser({ provider, providerId, name, email, avatarUrl }) {
  const { rows } = await pool.query(
    `INSERT INTO users (provider, provider_id, name, email, avatar_url)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (provider, provider_id) DO UPDATE
       SET name = EXCLUDED.name, email = EXCLUDED.email,
           avatar_url = EXCLUDED.avatar_url, last_login_at = now()
     RETURNING *`,
    [provider, providerId, name, email, avatarUrl],
  );
  return rows[0];
}

async function findUser(id) {
  const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
  return rows[0] || null;
}

const publicUser = (u) => ({
  id: String(u.id),
  name: u.name,
  email: u.email,
  avatarUrl: u.avatar_url,
  provider: u.provider,
});

module.exports = { upsertUser, findUser, publicUser };
