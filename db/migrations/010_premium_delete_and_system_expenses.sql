-- Mark expenses that the system generated (e.g. GrowthHub subscription auto-expense)
ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS is_system_generated BOOLEAN NOT NULL DEFAULT FALSE;

-- The GrowthHub subscription amount, per month, in UGX.
-- Put your premium price here. You can change it in the DB later without a code deploy.
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO platform_settings (key, value)
VALUES ('premium_price_ugx', '30000')
ON CONFLICT (key) DO NOTHING;