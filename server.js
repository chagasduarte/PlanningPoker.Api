const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
const config = require('./src/config');
const { migrate } = require('./src/db');
const { router: authRouter, userFromToken } = require('./src/auth');
const { logActivity } = require('./src/activity');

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

let users = [];
let isRevailed = false;

io.on('connection', (socket) => {
  const account = socket.data.account;
  console.log(`🔌 ${account.name} conectado: ${socket.id}`);
  const log = (action, metadata) => logActivity(account.id, action, metadata);

  socket.on('join', ({ role } = {}) => {
    if (users.some(u => u.id === socket.id)) return;
    // Identidade vem da conta autenticada; o cliente só escolhe o papel.
    const user = {
      id: socket.id,
      name: account.name,
      avatarUrl: account.avatar_url,
      role: role === 'observer' ? 'observer' : 'voter',
    };
    users.push(user);
    socket.emit('userInfo', user);
    io.emit('updateUsers', users);
    log('join_room', { role: user.role });
  });

  socket.on('vote', ({ id, card }) => {
    const user = users.find(u => u.id === id);
    // Só pode votar em nome de si mesmo.
    if (user && user.id === socket.id && user.role === 'voter') {
      user.card = card;
      io.emit('updateUsers', users);
      log('vote', { card });
    }
  });

  socket.on('reveal', () => {
    isRevailed = true;
    io.emit('revealCards');
    log('reveal');
  });

  socket.on('reset', () => {
    isRevailed = false;
    users.forEach(u => delete u.card);
    io.emit('updateUsers', users);
    io.emit('resetCards');
    log('reset');
  });

  socket.on('init', () => {
    socket.emit('init', isRevailed);
  });

  socket.on('throwBall', (ball) => {
    io.emit('throwBalls', ball);
    log('throw_ball');
  });

  socket.on('disconnect', () => {
    if (users.some(u => u.id === socket.id)) log('leave_room');
    users = users.filter(u => u.id !== socket.id);
    io.emit('updateUsers', users);
    console.log(`❌ ${account.name} desconectado: ${socket.id}`);
  });
});

migrate()
  .then(() => server.listen(config.port, () => console.log(`🚀 Servidor rodando na porta ${config.port}`)))
  .catch((err) => {
    console.error('Falha ao migrar o banco:', err);
    process.exit(1);
  });
