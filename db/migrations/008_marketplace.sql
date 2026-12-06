-- Platform categories
CREATE TABLE IF NOT EXISTS platform_categories (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  slug TEXT UNIQUE NOT NULL
);

-- Products map to a platform category (nullable)
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS platform_category_id INTEGER
    REFERENCES platform_categories(id) ON DELETE SET NULL;

-- Order groups for marketplace orders
CREATE TABLE IF NOT EXISTS order_groups (
  id SERIAL PRIMARY KEY,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS group_id INTEGER
    REFERENCES order_groups(id) ON DELETE SET NULL;

-- Seed platform categories
INSERT INTO platform_categories (name, slug) VALUES
  ('Food & Beverage', 'food-beverage'),
  ('Electronics', 'electronics'),
  ('Clothing & Fashion', 'clothing-fashion'),
  ('Hardware', 'hardware'),
  ('Home & Living', 'home-living'),
  ('Health & Beauty', 'health-beauty'),
  ('Stationery & Books', 'stationery-books'),
  ('Agriculture', 'agriculture'),
  ('Services', 'services'),
  ('Other', 'other')
ON CONFLICT (slug) DO NOTHING;

-- Index for marketplace queries
CREATE INDEX IF NOT EXISTS idx_products_marketplace
  ON products (platform_category_id, is_active)
  WHERE is_active = TRUE AND platform_category_id IS NOT NULL;