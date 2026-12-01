const db = require('./db');

/**
 * Record a stock movement and update the cached stock_qty on products.
 * Must be called inside an existing transaction if `client` is passed.
 */
async function recordMovement(client, {
  businessId,
  productId,
  type,          // 'initial' | 'restock' | 'sale' | 'adjustment'
  qtyChange,     // positive for additions, negative for sales/adjustments
  unitCost,      // nullable
  note,          // nullable
  saleId,        // nullable
}) {
  const runner = client || db;
  await runner.query(
    `INSERT INTO stock_movements
       (business_id, product_id, type, qty_change, unit_cost, note, sale_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [businessId, productId, type, qtyChange, unitCost ?? null, note ?? null, saleId ?? null]
  );
  await runner.query(
    'UPDATE products SET stock_qty = stock_qty + $1 WHERE id = $2',
    [qtyChange, productId]
  );
}

function statusOf(product) {
  const qty = Number(product.stock_qty);
  const threshold = Number(product.low_stock_threshold || 5);
  if (qty <= 0) return { key: 'out', label: 'Out of stock' };
  if (qty <= threshold) return { key: 'low', label: 'Low stock' };
  return { key: 'in', label: 'In stock' };
}

module.exports = { recordMovement, statusOf };