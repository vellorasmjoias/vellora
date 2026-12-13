require('dotenv').config();
const crypto = require('crypto');
const { query, getPool, runSetup } = require('../api/_db');
const { hasNeonStorage, uploadBufferToNeon } = require('../api/_storage');

// Dados públicos do seu config.js antigo do Supabase
const SUPABASE_URL = (process.env.OLD_SUPABASE_URL || 'https://pmzrookdzllmeeupwdhz.supabase.co').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.OLD_SUPABASE_KEY || 'sb_publishable_vvPij3E_s9HynKAr7P4_gw_UbUwlySO';

async function fetchSupabaseTable(table) {
  const url = `${SUPABASE_URL}/rest/v1/${table}?select=*`;
  const headers = { apikey: SUPABASE_KEY, Accept: 'application/json' };
  if (SUPABASE_KEY.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  }

  let res = await fetch(url, { headers });
  if (res.status === 401 && !headers.Authorization) {
    res = await fetch(url, {
      headers: { ...headers, Authorization: `Bearer ${SUPABASE_KEY}` }
    });
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Erro ao ler "${table}" no Supabase (HTTP ${res.status}): ${txt}`);
  }
  return res.json();
}

function guessExt(contentType, url, fallback) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
  if (ct.includes('webm')) return 'webm';
  if (ct.includes('mp4')) return 'mp4';
  const m = String(url || '').split('?')[0].match(/\.([a-zA-Z0-9]{2,5})$/);
  return m ? m[1].toLowerCase() : fallback;
}

async function copyFileToNeon(sourceUrl, kind) {
  if (!sourceUrl || typeof sourceUrl !== 'string') return '';
  // Se já aponta para o Neon, não baixa de novo
  if (sourceUrl.startsWith('/api/s3/') || sourceUrl.startsWith('/api/media/')) {
    return sourceUrl;
  }

  const res = await fetch(sourceUrl);
  if (!res.ok) {
    console.warn(`  [AVISO] Não foi possível baixar (${res.status}): ${sourceUrl}`);
    return sourceUrl;
  }

  const contentType = res.headers.get('content-type') || (kind === 'video' ? 'video/mp4' : 'image/jpeg');
  const buffer = Buffer.from(await res.arrayBuffer());
  const ext = guessExt(contentType, sourceUrl, kind === 'video' ? 'mp4' : 'jpg');

  if (hasNeonStorage()) {
    const key = kind === 'video'
      ? `videos/cat-${crypto.randomUUID()}.${ext}`
      : `pecas/${crypto.randomUUID()}.${ext}`;
    return uploadBufferToNeon(key, buffer, contentType);
  }

  if (kind === 'image') {
    const { rows } = await query(
      'INSERT INTO media (content_type, data) VALUES ($1, $2) RETURNING id',
      [contentType, buffer]
    );
    return `/api/media/${rows[0].id}`;
  }

  console.warn('  [AVISO] Neon Object Storage não configurado; mantendo link original do vídeo.');
  return sourceUrl;
}

(async () => {
  try {
    console.log('1/5 Verificando tabelas no Neon...');
    await runSetup();

    console.log('2/5 Migrando configurações da loja (settings)...');
    const settingsList = await fetchSupabaseTable('settings');
    if (settingsList[0]) {
      const s = settingsList[0];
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
          s.store_name || 'Vellora',
          s.tagline || '',
          s.whatsapp || '',
          Number(s.installments || 5),
          s.pix_key || '',
          s.pix_name || '',
          s.pix_city || '',
          Number(s.free_ship_from || 0),
          s.pickup_text || ''
        ]
      );
      console.log('  Configurações migradas ✓');
    }

    console.log('3/5 Migrando tabela de frete (shipping_rates)...');
    const rates = await fetchSupabaseTable('shipping_rates');
    for (const r of rates) {
      await query(
        `INSERT INTO shipping_rates (uf, price, days) VALUES ($1,$2,$3)
         ON CONFLICT (uf) DO UPDATE SET price = EXCLUDED.price, days = EXCLUDED.days`,
        [r.uf, Number(r.price || 0), r.days || '']
      );
    }
    console.log(`  ${rates.length} estados de frete migrados ✓`);

    console.log('4/5 Migrando produtos e fotos (products)...');
    const products = await fetchSupabaseTable('products');
    const existingRes = await query('SELECT id, image_url FROM products');
    const existingMap = new Map(existingRes.rows.map(r => [r.id, r.image_url]));

    let okCount = 0;
    for (const p of products) {
      let imageUrl = existingMap.get(p.id) || '';
      const alreadyInNeon = imageUrl.startsWith('/api/s3/') || imageUrl.startsWith('/api/media/');
      if (!alreadyInNeon) {
        imageUrl = p.image_url ? await copyFileToNeon(p.image_url, 'image') : '';
      }

      await query(
        `INSERT INTO products (id, name, price, old_price, category, description, image_url, sold_out, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           price = EXCLUDED.price,
           old_price = EXCLUDED.old_price,
           category = EXCLUDED.category,
           description = EXCLUDED.description,
           image_url = EXCLUDED.image_url,
           sold_out = EXCLUDED.sold_out`,
        [
          p.id,
          p.name,
          Number(p.price || 0),
          p.old_price == null ? null : Number(p.old_price),
          p.category || 'Outros',
          p.description || '',
          imageUrl,
          Boolean(p.sold_out),
          p.created_at || new Date().toISOString()
        ]
      );
      okCount++;
      console.log(`  [${okCount}/${products.length}] ${p.name} -> ${imageUrl || 'sem foto'}`);
    }

    console.log('5/5 Migrando vídeos das categorias (categories)...');
    const categories = await fetchSupabaseTable('categories');
    const existingCatRes = await query('SELECT name, video_url FROM categories');
    const existingCatMap = new Map(existingCatRes.rows.map(r => [r.name, r.video_url]));

    for (const c of categories) {
      let videoUrl = existingCatMap.get(c.name) || '';
      const alreadyInNeon = videoUrl.startsWith('/api/s3/');
      if (!alreadyInNeon && c.video_url) {
        console.log(`  Baixando e enviando vídeo de "${c.name}"...`);
        videoUrl = await copyFileToNeon(c.video_url, 'video');
      }
      await query(
        `INSERT INTO categories (name, video_url) VALUES ($1,$2)
         ON CONFLICT (name) DO UPDATE SET video_url = EXCLUDED.video_url`,
        [c.name, videoUrl || null]
      );
      console.log(`  Categoria "${c.name}" migrada ✓`);
    }

    console.log('\nMigração concluída com sucesso!');
  } catch (err) {
    console.error('\nErro na migração:', err.message);
    process.exitCode = 1;
  } finally {
    try { await getPool().end(); } catch (_) {}
  }
})();