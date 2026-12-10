const config = require('./src/config');
const { migrate } = require('./src/db');
const { createApp } = require('./src/app');

const { server } = createApp();

migrate()
  .then(() => server.listen(config.port, () => console.log(`🚀 Servidor rodando na porta ${config.port}`)))
  .catch((err) => {
    console.error('Falha ao migrar o banco:', err);
    process.exit(1);
  });
