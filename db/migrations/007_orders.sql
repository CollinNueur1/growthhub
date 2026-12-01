CREATE TABLE IF NOT EXISTS orders (
  id             SERIAL PRIMARY KEY,
  business_id    INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_name  TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  note           TEXT,
  status         TEXT NOT NULL DEFAULT 'new'
                 CHECK (status IN ('new', 'contacted', 'fulfilled', 'cancelled')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  id           SERIAL PRIMARY KEY,
  order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id   INTEGER REFERENCES products(id) ON DELETE SET NULL,
  product_name_snapshot TEXT NOT NULL,
  unit_price_snapshot   NUMERIC(12,2) NOT NULL,
  quantity              INTEGER NOT NULL,
  line_total            NUMERIC(12,2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_business_created
  ON orders (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_items_order
  ON order_items (order_id);