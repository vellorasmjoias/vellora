-- Schema completo da loja Vellora Semijoias para Neon Postgres (PostgreSQL)
-- Pode ser executado no Neon SQL Editor ou via `npm run db:init` sem apagar dados existentes.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============ USUÁRIOS (substitui auth.users + admins do Supabase) ============
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  is_admin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));

-- ============ PRODUTOS ============
CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  price numeric(10,2) NOT NULL DEFAULT 0,
  old_price numeric(10,2),
  category text NOT NULL DEFAULT 'Outros',
  description text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '',
  sold_out boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ============ CONFIGURAÇÕES DA LOJA ============
CREATE TABLE IF NOT EXISTS settings (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  store_name text NOT NULL DEFAULT 'Vellora',
  tagline text NOT NULL DEFAULT 'Brilho que conta a sua história',
  whatsapp text NOT NULL DEFAULT '',
  installments int NOT NULL DEFAULT 5,
  pix_key text NOT NULL DEFAULT '',
  pix_name text NOT NULL DEFAULT '',
  pix_city text NOT NULL DEFAULT '',
  free_ship_from numeric(10,2) NOT NULL DEFAULT 0,
  pickup_text text NOT NULL DEFAULT ''
);

INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ============ VÍDEOS DAS CATEGORIAS ============
CREATE TABLE IF NOT EXISTS categories (
  name text PRIMARY KEY,
  video_url text
);

-- ============ SACOLA ============
CREATE TABLE IF NOT EXISTS cart_items (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty int NOT NULL DEFAULT 1 CHECK (qty > 0 AND qty <= 20),
  PRIMARY KEY (user_id, product_id)
);

-- ============ PEDIDOS ============
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigint GENERATED ALWAYS AS IDENTITY,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  user_email text,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  total numeric(10,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'aguardando' CHECK (status IN ('aguardando','pago','enviado','cancelado')),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  ship_method text NOT NULL DEFAULT 'entrega',
  ship_price numeric(10,2) NOT NULL DEFAULT 0,
  ship_cep text,
  ship_uf text,
  ship_days text,
  customer_name text,
  customer_phone text,
  address jsonb,
  tracking text,
  shipped_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at DESC);

-- ============ FRETE POR ESTADO ============
CREATE TABLE IF NOT EXISTS shipping_rates (
  uf text PRIMARY KEY,
  price numeric(10,2) NOT NULL DEFAULT 0,
  days text NOT NULL DEFAULT ''
);

INSERT INTO shipping_rates (uf, price, days) VALUES
  ('SP',15,'2 a 5 dias úteis'),
  ('RJ',20,'3 a 6 dias úteis'),('MG',20,'3 a 6 dias úteis'),('ES',20,'3 a 6 dias úteis'),
  ('PR',22,'4 a 7 dias úteis'),('SC',22,'4 a 7 dias úteis'),('RS',22,'4 a 7 dias úteis'),
  ('DF',25,'4 a 8 dias úteis'),('GO',25,'4 a 8 dias úteis'),('MT',25,'4 a 8 dias úteis'),('MS',25,'4 a 8 dias úteis'),
  ('BA',28,'5 a 9 dias úteis'),('SE',28,'5 a 9 dias úteis'),('AL',28,'5 a 9 dias úteis'),('PE',28,'5 a 9 dias úteis'),('PB',28,'5 a 9 dias úteis'),
  ('RN',28,'5 a 9 dias úteis'),('CE',28,'5 a 9 dias úteis'),('PI',28,'5 a 9 dias úteis'),('MA',28,'5 a 9 dias úteis'),
  ('AM',32,'7 a 12 dias úteis'),('PA',32,'7 a 12 dias úteis'),('AC',32,'7 a 12 dias úteis'),('RO',32,'7 a 12 dias úteis'),
  ('RR',32,'7 a 12 dias úteis'),('AP',32,'7 a 12 dias úteis'),('TO',32,'7 a 12 dias úteis')
ON CONFLICT (uf) DO NOTHING;

-- ============ ELOGIOS DAS CLIENTES ============
CREATE TABLE IF NOT EXISTS reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  author text NOT NULL CHECK (char_length(author) BETWEEN 2 AND 40),
  stars int NOT NULL CHECK (stars BETWEEN 1 AND 5),
  body text NOT NULL CHECK (char_length(body) BETWEEN 5 AND 400),
  verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ============ MÍDIA FALLBACK (caso Neon Object Storage ainda não tenha sido ativado) ============
CREATE TABLE IF NOT EXISTS media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_type text NOT NULL DEFAULT 'image/jpeg',
  data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
