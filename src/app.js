const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
const config = require('./config');
const { router: authRouter, userFromToken } = require('./auth');
const { logActivity } = require('./activity');
const { createRoomsRouter, checkAccess } = require('./rooms');
const { games, getGame, dropIfEmpty } = require('./state');

function createApp() {
  const app = express();
  app.use(cors({ origin: config.frontendUrl }));
  app.use('/auth', authRouter);

  // ROTA VISUAL PARA TESTE NO NAVEGADOR
  app.get('/', (req, res) => {
    res.send(`
      <html>
        <head>
          <title>Planning Poker API</title>
          <style>
            body {
              font-family: Arial, sans-serif;
              text-align: center;
              background-color: #f0f0f0;
              margin-top: 100px;
            }
            h1 {
              color: green;
            }
          </style>
        </head>
        <body>
          <h1>🟢 Planning Poker API está rodando!</h1>
          <p>Socket.IO está escutando por conexões em tempo real.</p>
        </body>
      </html>
    `);
  });

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: config.frontendUrl
    }
  });

  // Só conexões autenticadas (JWT emitido após o login OAuth) entram.
  io.use(async (socket, next) => {
    const account = await userFromToken(socket.handshake.auth?.token);
    if (!account) return next(new Error('unauthorized'));
    socket.data.account = account;
    next();
  });

  app.use('/rooms', createRoomsRouter({
    // Sala apagada pelo dono: avisa e tira todos dela.
    onDeleted: async (roomId) => {
      io.to(roomId).emit('roomClosed');
      for (const s of await io.in(roomId).fetchSockets()) {
        s.data.roomId = null;
        s.leave(roomId);
      }
      games.delete(roomId);
    },
  }));

  io.on('connection', (socket) => {
    const account = socket.data.account;
    console.log(`🔌 ${account.name} conectado: ${socket.id}`);
    const log = (action, metadata = {}) =>
      logActivity(account.id, action, { ...metadata, roomId: socket.data.roomId });

    // Retorna a partida da sala em que o socket está (ou null).
    const currentGame = () => {
      const roomId = socket.data.roomId;
      return roomId && games.has(roomId) ? { roomId, game: getGame(roomId) } : null;
    };

    const leaveRoom = () => {
      const ctx = currentGame();
      if (!ctx) return;
      const { roomId, game } = ctx;
      log('leave_room');
      game.users = game.users.filter(u => u.id !== socket.id);
      socket.leave(roomId);
      socket.data.roomId = null;
      io.to(roomId).emit('updateUsers', game.users);
      dropIfEmpty(roomId);
    };

    socket.on('join', async ({ roomId, role, password } = {}, ack = () => {}) => {
      if (socket.data.roomId) return ack({ ok: false, error: 'already_joined' });

      let access;
      try {
        access = await checkAccess(roomId, account, password);
      } catch (err) {
        console.error('Erro ao validar acesso à sala:', err.message);
        return ack({ ok: false, error: 'server_error' });
      }
      if (!access.ok) return ack(access);
      // A conexão pode ter fechado ou entrado em outra sala durante a consulta.
      if (socket.disconnected || socket.data.roomId) return;

      // Identidade vem da conta autenticada; o cliente só escolhe o papel.
      const user = {
        id: socket.id,
        name: account.name,
        avatarUrl: account.avatar_url,
        role: role === 'observer' ? 'observer' : 'voter',
      };
      const game = getGame(roomId);
      game.users.push(user);
      socket.data.roomId = roomId;
      socket.join(roomId);

      socket.emit('userInfo', user);
      socket.emit('init', game.isRevealed);
      io.to(roomId).emit('updateUsers', game.users);
      log('join_room', { role: user.role });
      ack({ ok: true });
    });

    socket.on('vote', ({ card } = {}) => {
      const ctx = currentGame();
      const user = ctx?.game.users.find(u => u.id === socket.id);
      // Só vota em nome de si mesmo.
      if (user && user.role === 'voter' && typeof card === 'string') {
        user.card = card;
        io.to(ctx.roomId).emit('updateUsers', ctx.game.users);
        log('vote', { card });
      }
    });

    socket.on('reveal', () => {
      const ctx = currentGame();
      if (!ctx) return;
      ctx.game.isRevealed = true;
      io.to(ctx.roomId).emit('revealCards');
      log('reveal');
    });

    socket.on('reset', () => {
      const ctx = currentGame();
      if (!ctx) return;
      ctx.game.isRevealed = false;
      ctx.game.users.forEach(u => delete u.card);
      io.to(ctx.roomId).emit('updateUsers', ctx.game.users);
      io.to(ctx.roomId).emit('resetCards');
      log('reset');
    });

    socket.on('throwBall', (ball) => {
      const ctx = currentGame();
      if (!ctx) return;
      io.to(ctx.roomId).emit('throwBalls', ball);
      log('throw_ball');
    });

    socket.on('leave', leaveRoom);

    socket.on('disconnect', () => {
      leaveRoom();
      console.log(`❌ ${account.name} desconectado: ${socket.id}`);
    });
  });

  return { app, server, io };
}

module.exports = { createApp };
