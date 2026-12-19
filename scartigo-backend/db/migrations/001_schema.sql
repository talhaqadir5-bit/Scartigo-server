-- =====================================================================================
-- Scartigo centralized database (PostgreSQL 14+)
-- One schema shared by the mobile app API (/v1) and the admin dashboard API (/api).
-- Money is stored as NUMERIC(12,2) in PKR. All timestamps are TIMESTAMPTZ (UTC).
-- =====================================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy product search
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive emails

-- keeps updated_at current on every UPDATE
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END; $$ LANGUAGE plpgsql;

-- -------------------------------------------------------------------------------------
-- STAFF (admin dashboard accounts) -----------------------------------------------------
-- -------------------------------------------------------------------------------------
CREATE TABLE staff_users (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 TEXT        NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  email                CITEXT      NOT NULL UNIQUE,
  role                 TEXT        NOT NULL CHECK (role IN ('super_admin','admin','store_manager','inventory_clerk','support_agent','analyst')),
  status               TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  password_hash        TEXT        NOT NULL,
  must_change_password BOOLEAN     NOT NULL DEFAULT false,
  password_changed_at  TIMESTAMPTZ,
  mfa_enabled          BOOLEAN     NOT NULL DEFAULT false,
  mfa_secret           TEXT,                        -- AES-256-GCM encrypted
  pending_mfa_secret   TEXT,                        -- AES-256-GCM encrypted
  last_totp_step       BIGINT      NOT NULL DEFAULT 0,
  failed_logins        INT         NOT NULL DEFAULT 0,
  locked_until         TIMESTAMPTZ,
  last_login_at        TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_staff_users_updated BEFORE UPDATE ON staff_users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE staff_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID        NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash    TEXT        NOT NULL UNIQUE,        -- SHA-256 of the opaque refresh token
  prev_hash     TEXT,                               -- previous token, for reuse detection
  rotated_at    TIMESTAMPTZ,
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked       BOOLEAN     NOT NULL DEFAULT false,
  ip            TEXT,
  ua            TEXT,
  last_used_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_staff_sessions_user ON staff_sessions(user_id);
CREATE INDEX idx_staff_sessions_prev ON staff_sessions(prev_hash);
CREATE TRIGGER trg_staff_sessions_updated BEFORE UPDATE ON staff_sessions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- append-only: the application role should be granted INSERT/SELECT only (see db/roles.sql)
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor_type  TEXT        NOT NULL DEFAULT 'staff' CHECK (actor_type IN ('staff','customer','system')),
  actor_id    UUID,
  actor_name  TEXT        NOT NULL,
  actor_role  TEXT,
  action      TEXT        NOT NULL,
  target      TEXT,
  meta        JSONB       NOT NULL DEFAULT '{}'::jsonb,
  ip          TEXT,
  ua          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_created ON audit_log(created_at DESC);
CREATE INDEX idx_audit_action  ON audit_log(action text_pattern_ops);

-- -------------------------------------------------------------------------------------
-- CUSTOMERS (mobile app shoppers) -------------------------------------------------------
-- -------------------------------------------------------------------------------------
CREATE TABLE customers (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT        NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  email           CITEXT      NOT NULL UNIQUE,
  phone           TEXT,
  password_hash   TEXT,                              -- NULL for legacy/imported shoppers
  avatar          TEXT,
  member_tier     TEXT        NOT NULL DEFAULT 'Silver Mart Member',
  points          INT         NOT NULL DEFAULT 100 CHECK (points >= 0),
  status          TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','deleted')),
  failed_logins   INT         NOT NULL DEFAULT 0,
  locked_until    TIMESTAMPTZ,
  last_login_at   TIMESTAMPTZ,
  last_active_at  TIMESTAMPTZ,
  marketing_opt_in BOOLEAN    NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_customers_created ON customers(created_at DESC);
CREATE INDEX idx_customers_status  ON customers(status);
CREATE INDEX idx_customers_search  ON customers USING gin ((name || ' ' || email::text || ' ' || coalesce(phone,'')) gin_trgm_ops);
CREATE TRIGGER trg_customers_updated BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE customer_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  token_hash    TEXT        NOT NULL UNIQUE,
  prev_hash     TEXT,
  rotated_at    TIMESTAMPTZ,
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked       BOOLEAN     NOT NULL DEFAULT false,
  device        TEXT,
  ip            TEXT,
  last_used_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_customer_sessions_customer ON customer_sessions(customer_id);
CREATE INDEX idx_customer_sessions_prev     ON customer_sessions(prev_hash);
CREATE TRIGGER trg_customer_sessions_updated BEFORE UPDATE ON customer_sessions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE password_resets (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  code_hash    TEXT        NOT NULL,
  attempts     INT         NOT NULL DEFAULT 0,
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_password_resets_customer ON password_resets(customer_id, created_at DESC);

-- -------------------------------------------------------------------------------------
-- CATALOGUE -----------------------------------------------------------------------------
-- -------------------------------------------------------------------------------------
CREATE TABLE categories (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        TEXT        NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9_]{2,40}$'),   -- id used by the mobile app chips
  name        TEXT        NOT NULL CHECK (char_length(name) BETWEEN 2 AND 40),
  color       TEXT        NOT NULL DEFAULT '#FF9E20' CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  icon        TEXT        NOT NULL DEFAULT 'category',
  description TEXT        NOT NULL DEFAULT '',
  active      BOOLEAN     NOT NULL DEFAULT true,
  sort_order  INT         NOT NULL DEFAULT 100,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_categories_name ON categories(lower(name));
CREATE TRIGGER trg_categories_updated BEFORE UPDATE ON categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE products (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barcode              TEXT          NOT NULL UNIQUE CHECK (barcode ~ '^[0-9A-Za-z-]{4,32}$'),
  name                 TEXT          NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  brand                TEXT          NOT NULL CHECK (char_length(brand) BETWEEN 1 AND 60),
  category_id          UUID          NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  description          TEXT          NOT NULL DEFAULT '',
  ingredients          TEXT[]        NOT NULL DEFAULT '{}',
  allergens            TEXT[]        NOT NULL DEFAULT '{}',
  labels               TEXT[]        NOT NULL DEFAULT '{}',
  unit                 TEXT,
  price                NUMERIC(12,2) NOT NULL CHECK (price >= 0),
  discount_percentage  NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (discount_percentage BETWEEN 0 AND 90),
  image                TEXT          NOT NULL DEFAULT '',
  stock                INT           NOT NULL DEFAULT 0 CHECK (stock >= 0),
  low_stock_threshold  INT           NOT NULL DEFAULT 10 CHECK (low_stock_threshold >= 0),
  available            BOOLEAN       NOT NULL DEFAULT true,
  rating               NUMERIC(3,2)  NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 5),
  rating_count         INT           NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  nutrition            JSONB         NOT NULL DEFAULT '{}'::jsonb,   -- per 100g/ml: kcal, fat, sugars, proteins, salt...
  nutriscore           TEXT,
  nova_group           SMALLINT,
  source               TEXT          NOT NULL DEFAULT 'admin',      -- admin | openfoodfacts | openbeautyfacts | openproductsfacts
  search_vector        TSVECTOR GENERATED ALWAYS AS (
                         setweight(to_tsvector('simple', coalesce(name,'')), 'A') ||
                         setweight(to_tsvector('simple', coalesce(brand,'')), 'A') ||
                         setweight(to_tsvector('simple', coalesce(description,'')), 'C')) STORED,
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_products_category  ON products(category_id);
CREATE INDEX idx_products_available ON products(available) WHERE available;
CREATE INDEX idx_products_discount  ON products(discount_percentage) WHERE discount_percentage > 0;
CREATE INDEX idx_products_stock     ON products(stock);
CREATE INDEX idx_products_created   ON products(created_at DESC);
CREATE INDEX idx_products_fts       ON products USING gin(search_vector);
CREATE INDEX idx_products_name_trgm ON products USING gin(name gin_trgm_ops);
CREATE INDEX idx_products_brand_trgm ON products USING gin(brand gin_trgm_ops);
CREATE TRIGGER trg_products_updated BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE stock_movements (
  id            BIGSERIAL PRIMARY KEY,
  product_id    UUID        REFERENCES products(id) ON DELETE SET NULL,
  product_name  TEXT        NOT NULL,
  delta         INT         NOT NULL CHECK (delta <> 0),
  reason        TEXT        NOT NULL CHECK (reason IN ('restock','damaged','expired','correction','returned','sale','sale_reversal')),
  before_qty    INT         NOT NULL,
  after_qty     INT         NOT NULL,
  by_name       TEXT        NOT NULL,
  order_id      UUID,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_movements_created ON stock_movements(created_at DESC);
CREATE INDEX idx_stock_movements_product ON stock_movements(product_id);

CREATE TABLE product_reviews (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  customer_id  UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  rating       SMALLINT    NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment      TEXT        NOT NULL DEFAULT '' CHECK (char_length(comment) <= 500),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, customer_id)
);
CREATE TRIGGER trg_product_reviews_updated BEFORE UPDATE ON product_reviews FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE offers (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name           TEXT          NOT NULL,
  description    TEXT          NOT NULL DEFAULT '',
  type           TEXT          NOT NULL CHECK (type IN ('percentage','flat')),
  value          NUMERIC(12,2) NOT NULL CHECK (value >= 0),
  category       TEXT          NOT NULL DEFAULT '',          -- category name, '' = all products
  starts_at      TIMESTAMPTZ   NOT NULL,
  ends_at        TIMESTAMPTZ   NOT NULL,
  active         BOOLEAN       NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CHECK (ends_at >= starts_at),
  CHECK (type <> 'percentage' OR value <= 90)
);
CREATE INDEX idx_offers_live ON offers(active, starts_at, ends_at);
CREATE TRIGGER trg_offers_updated BEFORE UPDATE ON offers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -------------------------------------------------------------------------------------
-- ORDERS & PAYMENTS ---------------------------------------------------------------------
-- -------------------------------------------------------------------------------------
CREATE SEQUENCE order_no_seq START 10000;

CREATE TABLE orders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no         TEXT          NOT NULL UNIQUE DEFAULT ('SC-' || nextval('order_no_seq')),
  customer_id      UUID          REFERENCES customers(id) ON DELETE SET NULL,
  subtotal         NUMERIC(12,2) NOT NULL CHECK (subtotal >= 0),
  discount         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax              NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  total            NUMERIC(12,2) NOT NULL CHECK (total >= 0),
  currency         TEXT          NOT NULL DEFAULT 'PKR',
  payment_method   TEXT          NOT NULL,
  payment_status   TEXT          NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','failed','refunded')),
  status           TEXT          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','cancelled','refunded')),
  mart_location    TEXT,
  terminal_id      TEXT,
  refund_reason    TEXT,
  refunded_by      TEXT,
  idempotency_key  TEXT,
  points_earned    INT           NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  UNIQUE (customer_id, idempotency_key)
);
CREATE INDEX idx_orders_customer ON orders(customer_id, created_at DESC);
CREATE INDEX idx_orders_created  ON orders(created_at DESC);
CREATE INDEX idx_orders_status   ON orders(status);
CREATE INDEX idx_orders_pay      ON orders(payment_status, created_at);
CREATE TRIGGER trg_orders_updated BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE order_items (
  id                   BIGSERIAL PRIMARY KEY,
  order_id             UUID          NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id           UUID          REFERENCES products(id) ON DELETE SET NULL,
  name                 TEXT          NOT NULL,       -- snapshot at time of sale
  brand                TEXT          NOT NULL DEFAULT '',
  category             TEXT          NOT NULL,
  barcode              TEXT,
  image                TEXT          NOT NULL DEFAULT '',
  unit_price           NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  discount_percentage  NUMERIC(5,2)  NOT NULL DEFAULT 0,
  quantity             INT           NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  line_total           NUMERIC(12,2) NOT NULL CHECK (line_total >= 0)
);
CREATE INDEX idx_order_items_order   ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);

CREATE TABLE payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         UUID          NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider         TEXT          NOT NULL CHECK (provider IN ('sandbox','stripe','counter')),
  method           TEXT          NOT NULL,           -- card | bank | digital_wallet | counter
  amount           NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  currency         TEXT          NOT NULL DEFAULT 'PKR',
  status           TEXT          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','requires_action','succeeded','failed','refunded')),
  transaction_id   TEXT          UNIQUE,             -- our public reference (TXN-SC-...)
  provider_ref     TEXT,                             -- e.g. Stripe PaymentIntent id
  card_brand       TEXT,
  card_last4       TEXT CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),   -- never the full PAN / CVV
  failure_reason   TEXT,
  refunded_amount  NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_payments_order    ON payments(order_id);
CREATE UNIQUE INDEX uq_payments_provider_ref ON payments(provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE TRIGGER trg_payments_updated BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- processed webhook events (replay protection)
CREATE TABLE payment_webhook_events (
  id           TEXT PRIMARY KEY,
  provider     TEXT        NOT NULL,
  type         TEXT        NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -------------------------------------------------------------------------------------
-- SHOPPER ACTIVITY ----------------------------------------------------------------------
-- -------------------------------------------------------------------------------------
CREATE TABLE wishlist_items (
  customer_id  UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  product_id   UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, product_id)
);

CREATE TABLE cart_items (
  customer_id  UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  product_id   UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity     INT         NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, product_id)
);

CREATE TABLE scans (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    UUID        REFERENCES customers(id) ON DELETE SET NULL,
  barcode        TEXT        NOT NULL,
  barcode_type   TEXT,
  product_id     UUID        REFERENCES products(id) ON DELETE SET NULL,
  product_name   TEXT        NOT NULL DEFAULT 'Unknown product',
  result         TEXT        NOT NULL CHECK (result IN ('found','not_found')),
  added_to_cart  BOOLEAN     NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_scans_created  ON scans(created_at DESC);
CREATE INDEX idx_scans_result   ON scans(result, created_at DESC);
CREATE INDEX idx_scans_customer ON scans(customer_id, product_id, created_at DESC);
CREATE INDEX idx_scans_barcode  ON scans(barcode);

-- behavioural signals for the recommendation engine
CREATE TABLE interaction_events (
  id            BIGSERIAL PRIMARY KEY,
  customer_id   UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type          TEXT        NOT NULL CHECK (type IN ('productViewed','productSearched','productAddedToCart','productPurchased','wishlistAdded','categoryViewed','productScanned')),
  product_id    UUID        REFERENCES products(id) ON DELETE CASCADE,
  category_slug TEXT,
  search_query  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_events_customer ON interaction_events(customer_id, created_at DESC);
CREATE INDEX idx_events_product  ON interaction_events(product_id, created_at DESC);
CREATE INDEX idx_events_created  ON interaction_events(created_at DESC);

-- precomputed item-to-item similarity (collaborative filtering + content), refreshed by a job
CREATE TABLE product_similarity (
  product_id     UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  similar_id     UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  score          REAL        NOT NULL,
  cf_score       REAL        NOT NULL DEFAULT 0,
  content_score  REAL        NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, similar_id)
);
CREATE INDEX idx_similarity_score ON product_similarity(product_id, score DESC);

-- precomputed popularity, refreshed by a job
CREATE TABLE product_stats (
  product_id     UUID PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  units_30d      INT  NOT NULL DEFAULT 0,
  orders_30d     INT  NOT NULL DEFAULT 0,
  scans_30d      INT  NOT NULL DEFAULT 0,
  views_30d      INT  NOT NULL DEFAULT 0,
  popularity     REAL NOT NULL DEFAULT 0,
  trending       REAL NOT NULL DEFAULT 0,
  refreshed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_product_stats_pop ON product_stats(popularity DESC);

-- -------------------------------------------------------------------------------------
-- SCART AI ------------------------------------------------------------------------------
-- -------------------------------------------------------------------------------------
CREATE TABLE ai_chats (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id      UUID        REFERENCES customers(id) ON DELETE SET NULL,
  topic            TEXT        NOT NULL DEFAULT 'general' CHECK (topic IN ('product','discount','alternatives','bill','recommendation','general')),
  helpful          BOOLEAN,
  flagged          BOOLEAN     NOT NULL DEFAULT false,
  avg_response_ms  INT         NOT NULL DEFAULT 0,
  model            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_chats_created  ON ai_chats(created_at DESC);
CREATE INDEX idx_ai_chats_customer ON ai_chats(customer_id, updated_at DESC);
CREATE TRIGGER trg_ai_chats_updated BEFORE UPDATE ON ai_chats FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE ai_messages (
  id           BIGSERIAL PRIMARY KEY,
  chat_id      UUID        NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
  role         TEXT        NOT NULL CHECK (role IN ('user','assistant')),
  text         TEXT        NOT NULL,
  response_ms  INT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ai_messages_chat ON ai_messages(chat_id, id);

CREATE TABLE ai_config (
  id              SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),     -- single row
  enabled         BOOLEAN     NOT NULL DEFAULT true,
  tone            TEXT        NOT NULL DEFAULT 'friendly' CHECK (tone IN ('friendly','professional','concise')),
  blocked_topics  TEXT[]      NOT NULL DEFAULT '{}',
  quick_prompts   TEXT[]      NOT NULL DEFAULT '{}',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_ai_config_updated BEFORE UPDATE ON ai_config FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- -------------------------------------------------------------------------------------
-- NOTIFICATIONS & SETTINGS --------------------------------------------------------------
-- -------------------------------------------------------------------------------------
CREATE TABLE notifications (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title        TEXT        NOT NULL,
  message      TEXT        NOT NULL,
  type         TEXT        NOT NULL CHECK (type IN ('discount','offer','recommendation','order','system')),
  audience     TEXT        NOT NULL DEFAULT 'all' CHECK (audience IN ('all','active_30d','new_users','customer')),
  customer_id  UUID        REFERENCES customers(id) ON DELETE CASCADE,   -- set when audience = 'customer'
  status       TEXT        NOT NULL DEFAULT 'sent',
  sent_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_by      TEXT        NOT NULL DEFAULT 'system',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((audience = 'customer') = (customer_id IS NOT NULL))
);
CREATE INDEX idx_notifications_sent     ON notifications(sent_at DESC);
CREATE INDEX idx_notifications_customer ON notifications(customer_id, sent_at DESC) WHERE customer_id IS NOT NULL;
CREATE TRIGGER trg_notifications_updated BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE notification_reads (
  notification_id UUID        NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  customer_id     UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  read_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, notification_id)
);

CREATE TABLE store_settings (
  id                  SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),   -- single row
  store_name          TEXT          NOT NULL DEFAULT 'Scartigo Smart Mart',
  currency            TEXT          NOT NULL DEFAULT 'Rs.',
  tax_rate            NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (tax_rate BETWEEN 0 AND 50),
  low_stock_default   INT           NOT NULL DEFAULT 15,
  session_timeout_min INT           NOT NULL DEFAULT 15,
  enforce_mfa         BOOLEAN       NOT NULL DEFAULT false,
  maintenance_mode    BOOLEAN       NOT NULL DEFAULT false,
  mart_location       TEXT          NOT NULL DEFAULT 'Scartigo Smart Mart — Metro Express Branch',
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_store_settings_updated BEFORE UPDATE ON store_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- keep product rating aggregates in sync with reviews
CREATE OR REPLACE FUNCTION refresh_product_rating() RETURNS trigger AS $$
DECLARE pid UUID := COALESCE(NEW.product_id, OLD.product_id);
BEGIN
  UPDATE products p SET
    rating = COALESCE((SELECT ROUND(AVG(rating)::numeric, 2) FROM product_reviews WHERE product_id = pid), 0),
    rating_count = (SELECT COUNT(*) FROM product_reviews WHERE product_id = pid)
  WHERE p.id = pid;
  RETURN NULL;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_reviews_rating AFTER INSERT OR UPDATE OR DELETE ON product_reviews
  FOR EACH ROW EXECUTE FUNCTION refresh_product_rating();
