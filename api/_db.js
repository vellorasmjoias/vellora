const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const ws = require('ws');
const { Pool, neonConfig } = require('@neondatabase/serverless');

// Faz a conexão com o Neon passar pela porta 443 (WSS/HTTPS) em vez da 5432
neonConfig.webSocketConstructor = ws;

function getRuntimeConnectionString() {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.NEON_DATABASE_URL ||
    ''
  ).trim();
}

function getDirectConnectionString() {
  return (
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.DIRECT_URL ||
    getRuntimeConnectionString()
  ).trim();
}

function sanitizeConnStr(connStr) {
  try {
    const u = new URL(connStr);
    if (u.searchParams.has('channel_binding')) {
      u.searchParams.delete('channel_binding');
    }
    return u.toString();
  } catch (_) {
    return connStr;
  }
}

function createPool(rawConnStr) {
  if (!rawConnStr) {
    throw new Error('DATABASE_URL do Neon não configurada nas variáveis de ambiente.');
  }
  const connStr = sanitizeConnStr(rawConnStr);
  return new Pool({
    connectionString: connStr,
    max: 5,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 30000
  });
}

const globalForPg = globalThis;
function getPool() {
  if (!globalForPg.__velloraNeonPool) {
    globalForPg.__velloraNeonPool = createPool(getRuntimeConnectionString());
  }
  return globalForPg.__velloraNeonPool;
}

async function query(text, params) {
  return getPool().query(text, params);
}

let initPromise = null;
async function runSetup({ forceAdminUpdate = false } = {}) {
  const sqlPath = path.join(__dirname, '..', 'db', 'setup.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  const directStr = getDirectConnectionString();
  const useSeparate = directStr && directStr !== getRuntimeConnectionString();
  const setupPool = useSeparate ? createPool(directStr) : getPool();

  try {
    await setupPool.query(sql);

    const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const adminPassword = (process.env.ADMIN_PASSWORD || '').trim();

    if (adminEmail && adminPassword && adminPassword.length >= 6) {
      const existing = await setupPool.query(
        'SELECT id FROM users WHERE lower(email) = $1',
        [adminEmail]
      );
      if (existing.rows.length === 0) {
        const hash = await bcrypt.hash(adminPassword, 10);
        await setupPool.query(
          'INSERT INTO users (email, password_hash, is_admin) VALUES ($1, $2, true)',
          [adminEmail, hash]
        );
      } else if (forceAdminUpdate) {
        const hash = await bcrypt.hash(adminPassword, 10);
        await setupPool.query(
          'UPDATE users SET password_hash = $1, is_admin = true WHERE id = $2',
          [hash, existing.rows[0].id]
        );
      } else {
        await setupPool.query(
          'UPDATE users SET is_admin = true WHERE id = $1',
          [existing.rows[0].id]
        );
      }
    }
  } finally {
    if (useSeparate) {
      await setupPool.end();
    }
  }
}

async function ensureSchemaOnce() {
  if (!initPromise) {
    initPromise = runSetup().catch(err => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

module.exports = {
  getPool,
  query,
  runSetup,
  ensureSchemaOnce
};