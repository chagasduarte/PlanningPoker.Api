// Estado em memória das partidas ativas, por sala.
const games = new Map(); // roomId -> { users: [], isRevealed: boolean }

function getGame(roomId) {
  if (!games.has(roomId)) games.set(roomId, { users: [], isRevealed: false });
  return games.get(roomId);
}

function dropIfEmpty(roomId) {
  if (games.get(roomId)?.users.length === 0) games.delete(roomId);
}

const onlineCount = (roomId) => games.get(roomId)?.users.length ?? 0;

module.exports = { games, getGame, dropIfEmpty, onlineCount }; 
