const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { blockIfPaused } = require('../middleware/paused');
const { recordMovement } = require('../stock');
const { isPremium } = require('../plan');

const router = express.Router();

async function getBusiness(userId, resLocalsBusiness) {
  if (resLocalsBusiness) return resLocalsBusiness;
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  return rows[0];
}

async function loadPosCatalog(businessId, isSeller = false) {
  const { rows: products } = await db.query(
    `SELECT p.*, c.name AS category_name
     FROM products p
     LEFT JOIN product_categories c ON c.id = p.category_id
     WHERE p.business_id = $1 AND p.is_active = TRUE
     ORDER BY p.name`,
    [businessId]
  );
  const { rows: categories } = await db.query(
    'SELECT * FROM product_categories WHERE business_id = $1 ORDER BY name',
    [businessId]
  );
  const safeProducts = isSeller
    ? products.map(p => ({ ...p, cost_price: null, set_cost: null }))
    : products;
  return { products: safeProducts, categories };
}

// List sales
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [business.id];
    let where = 's.business_id = $1';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      where += ` AND s.seller_user_id = $${params.length}`;
    }

    const { rows: sales } = await db.query(
      `SELECT s.*,
              COALESCE((SELECT SUM(amount) FROM payments p WHERE p.sale_id = s.id), 0) AS paid
       FROM sales s
       WHERE ${where}
       ORDER BY s.created_at DESC
       LIMIT 100`,
      params
    );
    res.render('sales/list', {
      business,
      sales,
      isPremium: (b) => isPremium(b),
      isSeller: res.locals.isSeller,
    });
  } catch (err) {
    next(err);
  }
});

// New sale form (card-based POS cart)
router.get('/new', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const { products, categories } = await loadPosCatalog(business.id, !!res.locals.isSeller);
    res.render('sales/new', { business, products, categories, error: null });
  } catch (err) {
    next(err);
  }
});

// Create sale — expects items as JSON array in form field "items"
// Body: { customer_name, customer_phone, is_walk_in, items: [{product_id, quantity, unit_price, reason}], amount_paid, method, payment_note }
router.post('/', requireAuth, blockIfPaused, async (req, res, next) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) {
      await client.query('ROLLBACK');
      return res.redirect('/dashboard/business/new');
    }

    let items = req.body.items;
    if (typeof items === 'string') {
      try { items = JSON.parse(items); } catch { items = []; }
    }
    if (!Array.isArray(items) || items.length === 0) {
      await client.query('ROLLBACK');
      const { products, categories } = await loadPosCatalog(business.id, !!res.locals.isSeller);
      return res.render('sales/new', {
        business,
        products,
        categories,
        error: 'Add at least one product to the sale.',
      });
    }

    const isWalkIn = req.body.is_walk_in === 'on' || req.body.is_walk_in === 'true';
    const customerName = isWalkIn ? 'Walk-in customer' : (req.body.customer_name || '').trim() || null;
    const customerPhone = isWalkIn ? null : (req.body.customer_phone || '').trim() || null;

    // Load product rows and validate stock
    const productIds = items.map(i => Number(i.product_id)).filter(Boolean);
    const { rows: productRows } = await client.query(
      `SELECT p.* FROM products p
       WHERE p.business_id = $1 AND p.id = ANY($2::int[])`,
      [business.id, productIds]
    );
    const productMap = new Map(productRows.map(p => [p.id, p]));

    let total = 0;
    const prepared = [];
    for (const item of items) {
      const p = productMap.get(Number(item.product_id));
      if (!p) continue;

      const qty = Math.max(1, parseInt(item.quantity, 10) || 0);
      if (qty > p.stock_qty) {
        await client.query('ROLLBACK');
        const { products, categories } = await loadPosCatalog(business.id, !!res.locals.isSeller);
        return res.render('sales/new', {
          business,
          products,
          categories,
          error: `Not enough stock for ${p.name}. Available: ${p.stock_qty}.`,
        });
      }

      // Default to list price; allow override; enforce server-side cost floor
      const listPrice = Number(p.price);
      const cost = Number(p.cost_price);
      let unitPrice = item.unit_price !== undefined && item.unit_price !== ''
        ? Number(item.unit_price)
        : listPrice;
      if (!Number.isFinite(unitPrice) || unitPrice < 0) unitPrice = listPrice;
      if (unitPrice < cost) unitPrice = cost;

      const lineTotal = unitPrice * qty;
      total += lineTotal;

      prepared.push({
        product: p,
        qty,
        unitPrice,
        cost,
        lineTotal,
        reason: (item.reason || '').trim() || null,
      });
    }

    if (prepared.length === 0) {
      await client.query('ROLLBACK');
      return res.redirect('/dashboard/sales/new');
    }

    // Validate inline payment
    let amountPaid = req.body.amount_paid !== undefined && req.body.amount_paid !== ''
      ? Number(req.body.amount_paid)
      : 0;
    if (!Number.isFinite(amountPaid) || amountPaid < 0) amountPaid = 0;
    if (amountPaid > total + 0.001) {
      await client.query('ROLLBACK');
      const { products, categories } = await loadPosCatalog(business.id, !!res.locals.isSeller);
      return res.render('sales/new', {
        business,
        products,
        categories,
        error: `Amount paid cannot exceed the expected total of ${total.toFixed(2)}.`,
      });
    }
    const method = (req.body.method || '').trim() || null;
    const paymentNote = (req.body.payment_note || '').trim() || null;

    const sellerId = res.locals.isSeller ? req.session.userId : null;
    const { rows: saleRows } = await client.query(
      `INSERT INTO sales (business_id, customer_name, customer_phone, is_walk_in, total_amount, seller_user_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [business.id, customerName, customerPhone, isWalkIn, total, sellerId]
    );
    const saleId = saleRows[0].id;

    for (const { product, qty, unitPrice, cost, lineTotal, reason } of prepared) {
      await client.query(
        `INSERT INTO sale_items
           (sale_id, product_id, product_name_snapshot, unit_price_snapshot,
            unit_cost_snapshot, quantity, line_total, discount_reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [saleId, product.id, product.name, unitPrice, cost, qty, lineTotal, reason]
      );

      await recordMovement(client, {
        businessId: business.id,
        productId: product.id,
        type: 'sale',
        qtyChange: -qty,
        unitCost: cost,
        note: reason,
        saleId,
      });
    }

    if (amountPaid > 0) {
      await client.query(
        `INSERT INTO payments (business_id, sale_id, amount, method, note)
         VALUES ($1,$2,$3,$4,$5)`,
        [business.id, saleId, amountPaid, method, paymentNote]
      );
    }

    await client.query('COMMIT');
    res.redirect(`/dashboard/sales/${saleId}/receipt`);
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

// Printable receipt
router.get('/:id/receipt', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [req.params.id, business.id];
    let sql = 'SELECT * FROM sales WHERE id = $1 AND business_id = $2';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      sql += ` AND seller_user_id = $${params.length}`;
    }

    const { rows: saleRows } = await db.query(sql, params);
    const sale = saleRows[0];
    if (!sale) return res.status(404).send('Sale not found');

    const { rows: items } = await db.query(
      'SELECT * FROM sale_items WHERE sale_id = $1 ORDER BY id',
      [sale.id]
    );
    const { rows: payments } = await db.query(
      'SELECT * FROM payments WHERE sale_id = $1 ORDER BY paid_at',
      [sale.id]
    );
    const paid = payments.reduce((s, p) => s + Number(p.amount), 0);
    const balance = Number(sale.total_amount) - paid;

    res.render('sales/receipt', { business, sale, items, payments, paid, balance });
  } catch (err) {
    next(err);
  }
});

// Delete sale (premium owners only)
router.post('/:id/delete', requireAuth, blockIfPaused, async (req, res, next) => {
  try {
    if (!isPremium(res.locals.business)) {
      return res.redirect('/dashboard/billing?blocked=delete');
    }
    if (res.locals.isSeller) {
      return res.status(404).send('Not found');
    }
    const business = res.locals.business;
    const { rows } = await db.query(
      'SELECT id FROM sales WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    if (!rows[0]) return res.status(404).send('Sale not found');

    // Cascades: sale_items + payments are deleted by FK.
    // Stock movements linked via sale_id are set NULL (they survive for ledger history).
    await db.query('DELETE FROM sales WHERE id = $1 AND business_id = $2', [
      req.params.id,
      business.id,
    ]);

    res.redirect('/dashboard/sales');
  } catch (err) {
    next(err);
  }
});

module.exports = router;