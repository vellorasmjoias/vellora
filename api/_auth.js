const jwt = require('jsonwebtoken');
const { query } = require('./_db');

const COOKIE_NAME = 'vellora_session';

function getSecret() {
  return process.env.JWT_SECRET || 'vellora-dev-secret-mude-no-env';
}

function signSession(user) {
  return jwt.sign(
    { sub: user.id, email: user.email },
    getSecret(),
    { expiresIn: '30d' }
  );
}

function setSessionCookie(res, token) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 30 * 24 * 60 * 60 * 1000
  });
}

function clearSessionCookie(res) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/'
  });
}

async function getCurrentUser(req) {
  let token = req.cookies?.[COOKIE_NAME];
  if (!token) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    }
  }
  if (!token) return null;

  try {
    const payload = jwt.verify(token, getSecret());
    const { rows } = await query(
      'SELECT id, email, is_admin FROM users WHERE id = $1',
      [payload.sub]
    );
    return rows[0] || null;
  } catch (err) {
    return null;
  }
}

async function requireAuth(req, res, next) {
  try {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ error: 'Faça login para continuar.' });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

async function requireAdmin(req, res, next) {
  try {
    const user = await getCurrentUser(req);
    if (!user) return res.status(401).json({ error: 'Faça login para continuar.' });
    if (!user.is_admin) return res.status(403).json({ error: 'Acesso restrito à loja.' });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = {
  signSession,
  setSessionCookie,
  clearSessionCookie,
  getCurrentUser,
  requireAuth,
  requireAdmin
};
