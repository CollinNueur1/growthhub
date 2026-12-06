-- GrowthHub v2 migration: subscription, categories, cost price, inventory movements

-- ---------- users: role ----------
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'business'
  CHECK (role IN ('business', 'admin'));

-- ---------- businesses: subscription ----------
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'trial'
    CHECK (plan IN ('free', 'trial', 'premium')),
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS subscription_status TEXT NOT NULL DEFAULT 'active'
    CHECK (subscription_status IN ('active', 'expired', 'cancelled')),
  ADD COLUMN IF NOT EXISTS subscription_ends_at TIMESTAMPTZ;

-- Seed trial_ends_at for existing businesses: 30 days from now
UPDATE businesses
SET trial_ends_at = now() + interval '30 days'
WHERE trial_ends_at IS NULL;

-- ---------- product categories (per business) ----------
CREATE TABLE IF NOT EXISTS product_categories (
  id          SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, name)
);

-- ---------- expense categories (per business) ----------
CREATE TABLE IF NOT EXISTS expense_categories (
  id          SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, name)
);

-- ---------- products: cost price, category, low-stock threshold ----------
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES product_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER NOT NULL DEFAULT 5;

-- ---------- sale_items: cost snapshot + discount reason ----------
ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS unit_cost_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_reason TEXT;

-- ---------- stock_movements: full inventory ledger ----------
CREATE TABLE IF NOT EXISTS stock_movements (
  id          SERIAL PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('initial','restock','sale','adjustment')),
  qty_change  INTEGER NOT NULL,
  unit_cost   NUMERIC(12,2),
  note        TEXT,
  sale_id     INTEGER REFERENCES sales(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_business ON stock_movements(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id, created_at DESC);

-- ---------- Backfill: treat existing stock as 'initial' movement ----------
-- Only for products that have no movement yet (safe to re-run)
INSERT INTO stock_movements (business_id, product_id, type, qty_change, unit_cost, note)
SELECT p.business_id, p.id, 'initial', p.stock_qty, p.cost_price, 'Backfilled initial stock'
FROM products p
WHERE p.stock_qty > 0
  AND NOT EXISTS (SELECT 1 FROM stock_movements sm WHERE sm.product_id = p.id);

-- ---------- Indexes for reports ----------
CREATE INDEX IF NOT EXISTS idx_sales_business_created ON sales(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_business_paid ON payments(business_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_business_spent ON expenses(business_id, spent_at DESC);
