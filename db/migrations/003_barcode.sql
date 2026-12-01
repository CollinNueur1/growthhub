ALTER TABLE products
  ADD COLUMN IF NOT EXISTS barcode TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_products_business_barcode
  ON products (business_id, barcode)
  WHERE barcode IS NOT NULL;