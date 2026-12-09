const { pool } = require('./db');

/** Registra uma atividade. Nunca derruba o fluxo principal se o banco falhar. */
async function logActivity(userId, action, metadata = {}) {
  try {
    await pool.query(
      'INSERT INTO activity_log (user_id, action, metadata) VALUES ($1, $2, $3)',
      [userId, action, metadata],
    );
  } catch (err) {
    console.error('Falha ao registrar atividade:', err.message);
  }
}

async function listActivity(userId, limit = 50) {
  const { rows } = await pool.query(
    `SELECT id, action, metadata, created_at AS "createdAt"
       FROM activity_log WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [userId, Math.min(limit, 200)],
  );
  return rows;
}

module.exports = { logActivity, listActivity };
