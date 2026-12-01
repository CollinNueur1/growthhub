const db = require('./db');

const PRODUCT_DEFAULTS = [
  'General',
  'Food & Beverages',
  'Electronics',
  'Clothing',
  'Hardware',
  'Stationery',
];

const EXPENSE_DEFAULTS = [
  'Rent',
  'Utilities',
  'Transport',
  'Supplies',
  'Salaries',
  'Other',
];

async function seedIfEmpty(businessId) {
  const pc = await db.query(
    'SELECT COUNT(*)::int AS n FROM product_categories WHERE business_id = $1',
    [businessId]
  );
  if (pc.rows[0].n === 0) {
    for (const name of PRODUCT_DEFAULTS) {
      await db.query(
        'INSERT INTO product_categories (business_id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [businessId, name]
      );
    }
  }
  const ec = await db.query(
    'SELECT COUNT(*)::int AS n FROM expense_categories WHERE business_id = $1',
    [businessId]
  );
  if (ec.rows[0].n === 0) {
    for (const name of EXPENSE_DEFAULTS) {
      await db.query(
        'INSERT INTO expense_categories (business_id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [businessId, name]
      );
    }
  }
}

module.exports = { seedIfEmpty };