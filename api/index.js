require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');

const { getPool, query, ensureSchemaOnce } = require('./_db');
const {
  signSession,
  setSessionCookie,
  clearSessionCookie,
  getCurrentUser,
  requireAuth,
  requireAdmin
} = require('./_auth');
const { ufFromCep } = require('./_shipping');
const {
  hasNeonStorage,
  uploadBufferToNeon,
  createPresignedUploadUrl,
  createPresignedReadUrl,
  deleteObjectByUrl
} = require('./_storage');

const app = express();
app.use(cookieParser());
app.use(express.json({ limit: '4mb' }));

const mapProduct = p => ({
  ...p,
  price: Number(p.price || 0),
  old_price: p.old_price == null ? null : Number(p.old_price)
});

const mapSetting = s =>
  s
    ? {
        ...s,
        installments: Number(s.installments || 5),
        free_ship_from: Number(s.free_ship_from || 0)
      }
    : {
        id: 1,
        store_name: 'Vellora',
        tagline: 'Brilho que conta a sua história',
        whatsapp: '',
        installments: 5,
        pix_key: '',
        pix_name: '',
        pix_city: '',
        free_ship_from: 0,
        pickup_text: ''
      };

const mapOrder = o => ({
  ...o,
  number: Number(o.number),
  total: Number(o.total || 0),
  ship_price: Number(o.ship_price || 0)
});

const mapRate = r => ({
  ...r,
  price: Number(r.price || 0)
});

async function deleteMediaIfOwned(url) {
  if (!url || typeof url !== 'string') return;
  const m = url.match(/^\/api\/media\/([0-9a-f-]{36})$/i);
  if (m) {
    try {
      await query('DELETE FROM media WHERE id = $1', [m[1]]);
    } catch (_) {}
    return;
  }
  await deleteObjectByUrl(url);
}

// Cria automaticamente as tabelas e o admin na primeira requisição se ainda não rodou db:init
async function withAutoInit(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && err.code === '42P01') {
      await ensureSchemaOnce();
      return await fn();
    }
    throw err;
  }
}

// ==================== SAÚDE DO BANCO ====================
app.get('/api/health', async (req, res) => {
  try {
    await query('SELECT 1');
    let initialized = true;
    try {
      await query('SELECT id FROM settings WHERE id = 1');
    } catch (e) {
      if (e.code === '42P01') initialized = false;
      else throw e;
    }
    res.json({
      ok: true,
      db: 'Neon Postgres conectado',
      initialized,
      neonStorage: hasNeonStorage()
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ==================== CATÁLOGO PÚBLICO ====================
app.get('/api/catalog', async (req, res, next) => {
  try {
    const data = await withAutoInit(async () => {
      const [p, s, c, rv] = await Promise.all([
        query('SELECT * FROM products ORDER BY created_at DESC'),
        query('SELECT * FROM settings WHERE id = 1'),
        query('SELECT * FROM categories'),
        query('SELECT id, user_id, author, stars, body, verified, created_at FROM reviews ORDER BY created_at DESC LIMIT 100')
      ]);
      return {
        products: p.rows.map(mapProduct),
        settings: mapSetting(s.rows[0]),
        categories: c.rows,
        reviews: rv.rows
      };
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// ==================== SERVIR FOTOS E VÍDEOS DO NEON OBJECT STORAGE ====================
// Gera URL assinada temporária (funciona tanto com bucket privado quanto público)
app.get('/api/s3/*', async (req, res, next) => {
  try {
    if (!hasNeonStorage()) return res.status(404).end();
    const key = String(req.params[0] || '').replace(/^\/+/, '');
    if (!key || key.includes('..') || !/^(pecas|videos|uploads)\/[a-zA-Z0-9._-]+$/.test(key)) {
      return res.status(400).end();
    }
    const signedUrl = await createPresignedReadUrl(key);
    res.setHeader('Cache-Control', 'public, max-age=3000');
    res.redirect(302, signedUrl);
  } catch (err) {
    next(err);
  }
});

// ==================== SERVIR FOTOS FALLBACK NO BANCO ====================
app.get('/api/media/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).end();
    const { rows } = await query('SELECT content_type, data FROM media WHERE id = $1', [id]);
    if (!rows[0]) return res.status(404).end();
    res.setHeader('Content-Type', rows[0].content_type || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(rows[0].data);
  } catch (err) {
    next(err);
  }
});

// ==================== AUTENTICAÇÃO ====================
app.get('/api/auth/me', async (req, res, next) => {
  try {
    const user = await withAutoInit(() => getCurrentUser(req));
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/register', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Confira o e-mail digitado.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'A senha precisa ter pelo menos 6 caracteres.' });
    }

    const user = await withAutoInit(async () => {
      const exists = await query('SELECT id FROM users WHERE lower(email) = $1', [email]);
      if (exists.rows.length > 0) {
        const err = new Error('Este e-mail já tem conta. Use “Entrar”.');
        err.status = 409;
        throw err;
      }

      const hash = await bcrypt.hash(password, 10);
      const adminEnv = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
      const isAdmin = Boolean(adminEnv && email === adminEnv);

      const { rows } = await query(
        'INSERT INTO users (email, password_hash, is_admin) VALUES ($1, $2, $3) RETURNING id, email, is_admin',
        [email, hash, isAdmin]
      );
      return rows[0];
    });

    setSessionCookie(res, signSession(user));
    res.status(201).json({ user });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      return res.status(400).json({ error: 'Informe e-mail e senha.' });
    }

    const row = await withAutoInit(async () => {
      const { rows } = await query(
        'SELECT id, email, password_hash, is_admin FROM users WHERE lower(email) = $1',
        [email]
      );
      return rows[0];
    });

    if (!row || !(await bcrypt.compare(password, row.password_hash))) {
      return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
    }

    const user = { id: row.id, email: row.email, is_admin: row.is_admin };
    setSessionCookie(res, signSession(user));
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.post('/api/auth/change-password', requireAuth, async (req, res, next) => {
  try {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'A nova senha precisa ter pelo menos 6 caracteres.' });
    }
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0] || !(await bcrypt.compare(currentPassword, rows[0].password_hash))) {
      return res.status(400).json({ error: 'Senha atual incorreta.' });
    }
    const hash = await bcrypt.hash(newPassword, 10);
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== SACOLA ====================
app.get('/api/cart', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT product_id, qty FROM cart_items WHERE user_id = $1',
      [req.user.id]
    );
    res.json({ items: rows });
  } catch (err) {
    next(err);
  }
});

app.post('/api/cart/merge', requireAuth, async (req, res, next) => {
  try {
    const incoming = req.body?.items || {};
    const entries = Object.entries(incoming).filter(
      ([id, qty]) => /^[0-9a-f-]{36}$/i.test(id) && Number(qty) > 0
    );

    if (entries.length > 0) {
      for (const [productId, rawQty] of entries) {
        const qty = Math.min(20, Math.max(1, parseInt(rawQty, 10) || 1));
        await query(
          `INSERT INTO cart_items (user_id, product_id, qty)
           SELECT $1, id, $3 FROM products WHERE id = $2
           ON CONFLICT (user_id, product_id)
           DO UPDATE SET qty = LEAST(20, cart_items.qty + EXCLUDED.qty)`,
          [req.user.id, productId, qty]
        );
      }
    }

    const { rows } = await query(
      'SELECT product_id, qty FROM cart_items WHERE user_id = $1',
      [req.user.id]
    );
    res.json({ items: rows });
  } catch (err) {
    next(err);
  }
});

app.put('/api/cart', requireAuth, async (req, res, next) => {
  try {
    const productId = String(req.body?.product_id || '');
    const qty = parseInt(req.body?.qty, 10) || 0;
    if (!/^[0-9a-f-]{36}$/i.test(productId)) {
      return res.status(400).json({ error: 'Produto inválido.' });
    }
    if (qty <= 0) {
      await query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
        req.user.id,
        productId
      ]);
    } else {
      await query(
        `INSERT INTO cart_items (user_id, product_id, qty)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, product_id) DO UPDATE SET qty = EXCLUDED.qty`,
        [req.user.id, productId, Math.min(20, qty)]
      );
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== FRETE ====================
app.post('/api/shipping/quote', async (req, res, next) => {
  try {
    const cep = String(req.body?.cep || '');
    const subtotal = Number(req.body?.subtotal || 0);
    const uf = ufFromCep(cep);
    if (!uf) return res.json({ error: 'cep' });

    const [rateRes, setRes] = await Promise.all([
      query('SELECT uf, price, days FROM shipping_rates WHERE uf = $1', [uf]),
      query('SELECT free_ship_from FROM settings WHERE id = 1')
    ]);

    const rate = rateRes.rows[0];
    if (!rate) return res.json({ error: 'region', uf });

    const freeFrom = Number(setRes.rows[0]?.free_ship_from || 0);
    const free = freeFrom > 0 && subtotal >= freeFrom;
    res.json({
      uf,
      price: free ? 0 : Number(rate.price || 0),
      days: rate.days || '',
      free
    });
  } catch (err) {
    next(err);
  }
});

// ==================== PEDIDOS (CLIENTE) ====================
app.get('/api/orders', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC',
      [req.user.id]
    );
    res.json({ orders: rows.map(mapOrder) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/orders', requireAuth, async (req, res, next) => {
  const method = req.body?.method === 'retirada' ? 'retirada' : 'entrega';
  const cepRaw = String(req.body?.cep || '');
  const info = req.body?.info || {};

  if (JSON.stringify(info).length > 3000) {
    return res.status(400).json({ error: 'dados' });
  }

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');

    const cartRes = await client.query(
      `SELECT p.id AS product_id, p.name, p.price, c.qty
       FROM cart_items c
       JOIN products p ON p.id = c.product_id
       WHERE c.user_id = $1 AND p.sold_out = false`,
      [req.user.id]
    );

    const items = cartRes.rows.map(r => ({
      product_id: r.product_id,
      name: r.name,
      price: Number(r.price || 0),
      qty: Number(r.qty || 0)
    }));

    const subtotal = items.reduce((acc, it) => acc + it.price * it.qty, 0);
    if (subtotal <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'sacola vazia' });
    }

    const setRes = await client.query(
      'SELECT free_ship_from, pickup_text FROM settings WHERE id = 1'
    );
    const freeFrom = Number(setRes.rows[0]?.free_ship_from || 0);
    const pickupText = String(setRes.rows[0]?.pickup_text || '').trim();
    const cepDigits = cepRaw.replace(/\D/g, '');

    let shipMethod = 'entrega';
    let shipPrice = 0;
    let shipUf = null;
    let shipDays = null;

    if (method === 'retirada' && pickupText !== '') {
      shipMethod = 'retirada';
    } else {
      shipUf = ufFromCep(cepDigits);
      if (!shipUf) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'cep' });
      }
      const rateRes = await client.query(
        'SELECT price, days FROM shipping_rates WHERE uf = $1',
        [shipUf]
      );
      const rate = rateRes.rows[0];
      if (!rate) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'regiao' });
      }
      shipPrice = freeFrom > 0 && subtotal >= freeFrom ? 0 : Number(rate.price || 0);
      shipDays = rate.days || '';
    }

    const total = Number((subtotal + shipPrice).toFixed(2));
    const customerName = String(info.name || '').slice(0, 120);
    const customerPhone = String(info.phone || '').slice(0, 30);

    const orderRes = await client.query(
      `INSERT INTO orders
        (user_id, user_email, items, total, ship_method, ship_price, ship_cep, ship_uf, ship_days, customer_name, customer_phone, address)
       VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
       RETURNING *`,
      [
        req.user.id,
        req.user.email,
        JSON.stringify(items),
        total,
        shipMethod,
        shipPrice,
        cepDigits || null,
        shipUf,
        shipDays,
        customerName,
        customerPhone,
        JSON.stringify(info)
      ]
    );

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user.id]);
    await client.query('COMMIT');

    res.status(201).json({ order: mapOrder(orderRes.rows[0]) });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

// ==================== ELOGIOS ====================
app.get('/api/reviews', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT id, user_id, author, stars, body, verified, created_at FROM reviews ORDER BY created_at DESC LIMIT 100'
    );
    res.json({ reviews: rows });
  } catch (err) {
    next(err);
  }
});

async function isVerifiedBuyer(userId) {
  const { rows } = await query(
    "SELECT 1 FROM orders WHERE user_id = $1 AND status IN ('pago', 'enviado') LIMIT 1",
    [userId]
  );
  return rows.length > 0;
}

app.post('/api/reviews', requireAuth, async (req, res, next) => {
  try {
    const author = String(req.body?.author || '').trim();
    const stars = parseInt(req.body?.stars, 10);
    const body = String(req.body?.body || '').trim();

    if (author.length < 2 || author.length > 40) {
      return res.status(400).json({ error: 'Informe seu nome (2 a 40 letras).' });
    }
    if (!(stars >= 1 && stars <= 5)) {
      return res.status(400).json({ error: 'Escolha de 1 a 5 estrelas.' });
    }
    if (body.length < 5 || body.length > 400) {
      return res.status(400).json({ error: 'Escreva entre 5 e 400 caracteres.' });
    }

    const verified = await isVerifiedBuyer(req.user.id);
    const { rows } = await query(
      `INSERT INTO reviews (user_id, author, stars, body, verified)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [req.user.id, author, stars, body, verified]
    );
    res.status(201).json({ review: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        error: 'Você já enviou um elogio. Atualize a página para editá-lo.'
      });
    }
    next(err);
  }
});

app.put('/api/reviews/:id', requireAuth, async (req, res, next) => {
  try {
    const author = String(req.body?.author || '').trim();
    const stars = parseInt(req.body?.stars, 10);
    const body = String(req.body?.body || '').trim();

    if (author.length < 2 || author.length > 40) {
      return res.status(400).json({ error: 'Informe seu nome (2 a 40 letras).' });
    }
    if (!(stars >= 1 && stars <= 5)) {
      return res.status(400).json({ error: 'Escolha de 1 a 5 estrelas.' });
    }
    if (body.length < 5 || body.length > 400) {
      return res.status(400).json({ error: 'Escreva entre 5 e 400 caracteres.' });
    }

    const verified = await isVerifiedBuyer(req.user.id);
    const { rows } = await query(
      `UPDATE reviews SET author = $1, stars = $2, body = $3, verified = $4
       WHERE id = $5 AND user_id = $6
       RETURNING *`,
      [author, stars, body, verified, req.params.id, req.user.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Elogio não encontrado.' });
    res.json({ review: rows[0] });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/reviews/:id', requireAuth, async (req, res, next) => {
  try {
    if (req.user.is_admin) {
      await query('DELETE FROM reviews WHERE id = $1', [req.params.id]);
    } else {
      await query('DELETE FROM reviews WHERE id = $1 AND user_id = $2', [
        req.params.id,
        req.user.id
      ]);
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ==================== PAINEL DA LOJA (ADMIN) ====================
app.get('/api/admin/dashboard', requireAdmin, async (req, res, next) => {
  try {
    const [p, s, c, od, sr, rw] = await Promise.all([
      query('SELECT * FROM products ORDER BY created_at DESC'),
      query('SELECT * FROM settings WHERE id = 1'),
      query('SELECT * FROM categories'),
      query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 200'),
      query('SELECT * FROM shipping_rates ORDER BY uf'),
      query('SELECT * FROM reviews ORDER BY created_at DESC LIMIT 300')
    ]);
    res.json({
      products: p.rows.map(mapProduct),
      settings: mapSetting(s.rows[0]),
      categories: c.rows,
      orders: od.rows.map(mapOrder),
      shipping_rates: sr.rows.map(mapRate),
      reviews: rw.rows,
      neonStorage: hasNeonStorage()
    });
  } catch (err) {
    next(err);
  }
});

app.put('/api/admin/settings', requireAdmin, async (req, res, next) => {
  try {
    const b = req.body || {};
    const { rows } = await query('SELECT * FROM settings WHERE id = 1');
    const cur = mapSetting(rows[0]);

    const nextData = {
      store_name: b.store_name !== undefined ? String(b.store_name).trim() || 'Vellora' : cur.store_name,
      tagline: b.tagline !== undefined ? String(b.tagline).trim() : cur.tagline,
      whatsapp: b.whatsapp !== undefined ? String(b.whatsapp).trim() : cur.whatsapp,
      installments: b.installments !== undefined ? Math.min(12, Math.max(1, parseInt(b.installments, 10) || 5)) : cur.installments,
      pix_key: b.pix_key !== undefined ? String(b.pix_key).trim().replace(/\s/g, '') : cur.pix_key,
      pix_name: b.pix_name !== undefined ? String(b.pix_name).trim().slice(0, 25) : cur.pix_name,
      pix_city: b.pix_city !== undefined ? String(b.pix_city).trim().slice(0, 15) : cur.pix_city,
      free_ship_from: b.free_ship_from !== undefined ? Math.max(0, Number(b.free_ship_from) || 0) : cur.free_ship_from,
      pickup_text: b.pickup_text !== undefined ? String(b.pickup_text).trim() : cur.pickup_text
    };

    await query(
      `INSERT INTO settings (id, store_name, tagline, whatsapp, installments, pix_key, pix_name, pix_city, free_ship_from, pickup_text)
       VALUES (1,$1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET
         store_name = EXCLUDED.store_name,
         tagline = EXCLUDED.tagline,
         whatsapp = EXCLUDED.whatsapp,
         installments = EXCLUDED.installments,
         pix_key = EXCLUDED.pix_key,
         pix_name = EXCLUDED.pix_name,
         pix_city = EXCLUDED.pix_city,
         free_ship_from = EXCLUDED.free_ship_from,
         pickup_text = EXCLUDED.pickup_text`,
      [
        nextData.store_name,
        nextData.tagline,
        nextData.whatsapp,
        nextData.installments,
        nextData.pix_key,
        nextData.pix_name,
        nextData.pix_city,
        nextData.free_ship_from,
        nextData.pickup_text
      ]
    );
    res.json({ settings: nextData });
  } catch (err) {
    next(err);
  }
});

app.put('/api/admin/shipping-rates', requireAdmin, async (req, res, next) => {
  const rates = Array.isArray(req.body?.rates) ? req.body.rates : [];
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    for (const r of rates) {
      const uf = String(r.uf || '').trim().toUpperCase().slice(0, 2);
      if (!uf) continue;
      await client.query(
        `INSERT INTO shipping_rates (uf, price, days) VALUES ($1, $2, $3)
         ON CONFLICT (uf) DO UPDATE SET price = EXCLUDED.price, days = EXCLUDED.days`,
        [uf, Math.max(0, Number(r.price) || 0), String(r.days || '').trim()]
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

app.post('/api/admin/products', requireAdmin, async (req, res, next) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Dê um nome à peça.' });

    const { rows } = await query(
      `INSERT INTO products (name, price, old_price, category, description, image_url, sold_out)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING *`,
      [
        name,
        Math.max(0, Number(b.price) || 0),
        b.old_price ? Math.max(0, Number(b.old_price)) : null,
        String(b.category || '').trim() || 'Outros',
        String(b.description || '').trim(),
        String(b.image_url || '').trim(),
        Boolean(b.sold_out)
      ]
    );
    res.status(201).json({ product: mapProduct(rows[0]) });
  } catch (err) {
    next(err);
  }
});

app.put('/api/admin/products/:id', requireAdmin, async (req, res, next) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Dê um nome à peça.' });

    const prev = await query('SELECT image_url FROM products WHERE id = $1', [req.params.id]);
    const oldUrl = prev.rows[0]?.image_url || '';
    const newUrl = String(b.image_url || '').trim();

    const { rows } = await query(
      `UPDATE products
       SET name = $1, price = $2, old_price = $3, category = $4, description = $5, image_url = $6, sold_out = $7
       WHERE id = $8
       RETURNING *`,
      [
        name,
        Math.max(0, Number(b.price) || 0),
        b.old_price ? Math.max(0, Number(b.old_price)) : null,
        String(b.category || '').trim() || 'Outros',
        String(b.description || '').trim(),
        newUrl,
        Boolean(b.sold_out),
        req.params.id
      ]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Peça não encontrada.' });
    if (oldUrl && oldUrl !== newUrl) await deleteMediaIfOwned(oldUrl);
    res.json({ product: mapProduct(rows[0]) });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/admin/products/:id', requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await query('DELETE FROM products WHERE id = $1 RETURNING image_url', [
      req.params.id
    ]);
    if (rows[0]?.image_url) await deleteMediaIfOwned(rows[0].image_url);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.put('/api/admin/orders/:id', requireAdmin, async (req, res, next) => {
  try {
    const status = String(req.body?.status || '');
    if (!['aguardando', 'pago', 'enviado', 'cancelado'].includes(status)) {
      return res.status(400).json({ error: 'Status inválido.' });
    }
    const tracking = req.body?.tracking ? String(req.body.tracking).trim() : null;

    let result;
    if (status === 'pago') {
      result = await query(
        "UPDATE orders SET status = 'pago', paid_at = COALESCE(paid_at, now()) WHERE id = $1 RETURNING *",
        [req.params.id]
      );
    } else if (status === 'enviado') {
      result = await query(
        "UPDATE orders SET status = 'enviado', tracking = $2, shipped_at = now() WHERE id = $1 RETURNING *",
        [req.params.id, tracking]
      );
    } else {
      result = await query('UPDATE orders SET status = $2 WHERE id = $1 RETURNING *', [
        req.params.id,
        status
      ]);
    }

    const order = result.rows[0];
    if (!order) return res.status(404).json({ error: 'Pedido não encontrado.' });

    if (order.user_id && (status === 'pago' || status === 'enviado')) {
      await query('UPDATE reviews SET verified = true WHERE user_id = $1', [order.user_id]);
    }

    res.json({ order: mapOrder(order) });
  } catch (err) {
    next(err);
  }
});

app.put('/api/admin/categories', requireAdmin, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    const videoUrl = String(req.body?.video_url || '').trim();
    if (!name || !videoUrl) return res.status(400).json({ error: 'Dados inválidos.' });

    const prev = await query('SELECT video_url FROM categories WHERE name = $1', [name]);
    const oldUrl = prev.rows[0]?.video_url || '';

    await query(
      `INSERT INTO categories (name, video_url) VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET video_url = EXCLUDED.video_url`,
      [name, videoUrl]
    );
    if (oldUrl && oldUrl !== videoUrl) await deleteMediaIfOwned(oldUrl);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/admin/categories/:name', requireAdmin, async (req, res, next) => {
  try {
    const { rows } = await query('DELETE FROM categories WHERE name = $1 RETURNING video_url', [
      req.params.name
    ]);
    if (rows[0]?.video_url) await deleteMediaIfOwned(rows[0].video_url);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Upload de foto: usa Neon Object Storage (5 GB grátis) se configurado, ou salva no banco como fallback
app.post('/api/admin/upload-photo', requireAdmin, async (req, res, next) => {
  try {
    const dataUrl = String(req.body?.dataUrl || '');
    const m = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) return res.status(400).json({ error: 'Imagem inválida.' });

    const contentType = m[1];
    const buffer = Buffer.from(m[2], 'base64');
    if (buffer.length > 3 * 1024 * 1024) {
      return res.status(400).json({ error: 'Foto muito grande (máximo 3 MB).' });
    }

    if (hasNeonStorage()) {
      const ext = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
      const key = `pecas/${crypto.randomUUID()}.${ext}`;
      const url = await uploadBufferToNeon(key, buffer, contentType);
      return res.json({ url });
    }

    const { rows } = await query(
      'INSERT INTO media (content_type, data) VALUES ($1, $2) RETURNING id',
      [contentType, buffer]
    );
    res.json({ url: `/api/media/${rows[0].id}` });
  } catch (err) {
    next(err);
  }
});

// URL pré-assinada para enviar vídeos (até 50 MB) direto do navegador para o Neon Object Storage
app.post('/api/admin/presign-video', requireAdmin, async (req, res, next) => {
  try {
    if (!hasNeonStorage()) {
      return res.status(400).json({
        error: 'Ative o Neon Object Storage (AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY) para enviar vídeos.'
      });
    }
    const ext = String(req.body?.ext || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
    const contentType = String(req.body?.contentType || 'video/mp4').trim();
    if (!contentType.startsWith('video/')) {
      return res.status(400).json({ error: 'Envie apenas arquivos de vídeo.' });
    }
    const key = `videos/cat-${crypto.randomUUID()}.${ext}`;
    const signed = await createPresignedUploadUrl(key, contentType);
    res.json(signed);
  } catch (err) {
    next(err);
  }
});

app.use((err, req, res, next) => {
  console.error('[API ERROR]', err);
  res.status(500).json({ error: err.message || 'Erro interno no servidor.' });
});

module.exports = app;
