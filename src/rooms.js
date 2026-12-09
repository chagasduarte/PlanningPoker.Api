const crypto = require('crypto');
const express = require('express');
const { pool } = require('./db');
const { requireAuth } = require('./auth');
const { logActivity } = require('./activity');
const { onlineCount } = require('./state');

// ---------- senha ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function checkPassword(password, stored) {
  if (typeof password !== 'string' || !stored) return false;
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// ---------- repositório ----------
const newRoomId = () => crypto.randomBytes(6).toString('base64url');

async function findRoom(id) {
  const { rows } = await pool.query(
    `SELECT r.*, u.name AS owner_name FROM rooms r JOIN users u ON u.id = r.owner_id WHERE r.id = $1`,
    [id],
  );
  return rows[0] || null;
}

const publicRoom = (r, extra = {}) => ({
  id: r.id,
  name: r.name,
  isPublic: r.is_public,
  ownerId: String(r.owner_id),
  ownerName: r.owner_name,
  createdAt: r.created_at,
  online: onlineCount(r.id),
  ...extra,
});

/**
 * Decide se `account` pode entrar na sala.
 * Retorna { ok: true } ou { ok: false, error: 'not_found' | 'wrong_password' }.
 * O dono entra sem senha.
 */
async function checkAccess(roomId, account, password) {
  const room = typeof roomId === 'string' ? await findRoom(roomId) : null;
  if (!room) return { ok: false, error: 'not_found' };
  if (room.is_public || String(room.owner_id) === String(account.id)) return { ok: true, room };
  return checkPassword(password, room.password_hash)
    ? { ok: true, room }
    : { ok: false, error: 'wrong_password' };
}

// ---------- REST ----------
/** `onDeleted(roomId)` é chamado quando o dono apaga a sala (para desconectar quem está nela). */
function createRoomsRouter({ onDeleted }) {
  const router = express.Router();
  router.use(express.json());
  router.use(requireAuth);

  // Salas públicas + salas do usuário.
  router.get('/', async (req, res) => {
    const base = `SELECT r.*, u.name AS owner_name FROM rooms r JOIN users u ON u.id = r.owner_id`;
    const [pub, mine] = await Promise.all([
      pool.query(`${base} WHERE r.is_public ORDER BY r.created_at DESC LIMIT 50`),
      pool.query(`${base} WHERE r.owner_id = $1 ORDER BY r.created_at DESC`, [req.user.id]),
    ]);
    res.json({ public: pub.rows.map((r) => publicRoom(r)), mine: mine.rows.map((r) => publicRoom(r)) });
  });

  router.post('/', async (req, res) => {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const isPublic = req.body.isPublic !== false;
    const password = req.body.password;

    if (name.length < 1 || name.length > 60) {
      return res.status(400).json({ error: 'invalid_name' });
    }
    if (!isPublic && (typeof password !== 'string' || password.length < 4 || password.length > 100)) {
      return res.status(400).json({ error: 'invalid_password' });
    }

    const id = newRoomId();
    await pool.query(
      `INSERT INTO rooms (id, owner_id, name, is_public, password_hash) VALUES ($1, $2, $3, $4, $5)`,
      [id, req.user.id, name, isPublic, isPublic ? null : hashPassword(password)],
    );
    await logActivity(req.user.id, 'create_room', { roomId: id, isPublic });
    res.status(201).json(publicRoom(await findRoom(id)));
  });

  // Metadados para a tela de entrada. Nunca expõe o hash da senha.
  router.get('/:id', async (req, res) => {
    const room = await findRoom(req.params.id);
    if (!room) return res.status(404).json({ error: 'not_found' });
    res.json(publicRoom(room, { isOwner: String(room.owner_id) === String(req.user.id) }));
  });

  router.delete('/:id', async (req, res) => {
    const room = await findRoom(req.params.id);
    if (!room) return res.status(404).json({ error: 'not_found' });
    if (String(room.owner_id) !== String(req.user.id)) return res.status(403).json({ error: 'forbidden' });
    await pool.query('DELETE FROM rooms WHERE id = $1', [room.id]);
    await logActivity(req.user.id, 'delete_room', { roomId: room.id });
    onDeleted(room.id);
    res.status(204).end();
  });

  return router;
}

module.exports = { createRoomsRouter, checkAccess };
