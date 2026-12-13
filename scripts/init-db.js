require('dotenv').config();
const { runSetup, getPool } = require('../api/_db');

(async () => {
  try {
    console.log('Conectando ao Neon Postgres e aplicando db/setup.sql...');
    await runSetup({ forceAdminUpdate: true });
    console.log('Tabelas, 27 fretes iniciais e conta admin configuradas com sucesso!');
    if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
      console.warn('AVISO: Defina ADMIN_EMAIL e ADMIN_PASSWORD no .env para criar o login do painel.');
    } else {
      console.log('Admin configurado:', process.env.ADMIN_EMAIL);
    }
  } catch (err) {
    console.error('Erro ao inicializar o banco Neon:', err.message);
    process.exitCode = 1;
  } finally {
    try { await getPool().end(); } catch (_) {}
  }
})();
