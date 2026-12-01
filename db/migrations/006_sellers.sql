-- Extend role values (drop and recreate the CHECK constraint)
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('business', 'admin', 'seller'));

-- Seller belongs to a business (nullable; owners and admins leave it NULL)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE;

-- Record who made the sale / who recorded the expense
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS seller_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS recorded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;