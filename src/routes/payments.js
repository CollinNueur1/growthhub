const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { blockIfPaused } = require('../middleware/paused');

const router = express.Router();

async function getBusiness(userId, resLocalsBusiness) {
  if (resLocalsBusiness) return resLocalsBusiness;
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  return rows[0];
}

// Show form to record a payment against a sale
router.get('/:saleId/new', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [req.params.saleId, business.id];
    let sql = 'SELECT * FROM sales WHERE id = $1 AND business_id = $2';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      sql += ` AND seller_user_id = $${params.length}`;
    }

    const { rows: saleRows } = await db.query(sql, params);
    const sale = saleRows[0];
    if (!sale) return res.status(404).send('Sale not found');

    const { rows: payRows } = await db.query(
      'SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE sale_id = $1',
      [sale.id]
    );
    const paid = Number(payRows[0].paid);
    const balance = Number(sale.total_amount) - paid;

    res.render('payments/new', { business, sale, paid, balance, error: null, values: {} });
  } catch (err) {
    next(err);
  }
});

// Create a payment
router.post('/:saleId', requireAuth, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [req.params.saleId, business.id];
    let sql = 'SELECT * FROM sales WHERE id = $1 AND business_id = $2';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      sql += ` AND seller_user_id = $${params.length}`;
    }

    const { rows: saleRows } = await db.query(sql, params);
    const sale = saleRows[0];
    if (!sale) return res.status(404).send('Sale not found');

    const { rows: payRows } = await db.query(
      'SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE sale_id = $1',
      [sale.id]
    );
    const paid = Number(payRows[0].paid);
    const balance = Number(sale.total_amount) - paid;

    const amount = Number(req.body.amount);
    const method = (req.body.method || '').trim() || null;
    const note = (req.body.note || '').trim() || null;

    if (!amount || amount <= 0) {
      return res.render('payments/new', {
        business, sale, paid, balance,
        error: 'Enter a payment amount greater than zero.',
        values: req.body,
      });
    }
    if (amount > balance + 0.001) {
      return res.render('payments/new', {
        business, sale, paid, balance,
        error: `Amount exceeds outstanding balance of ${balance.toFixed(2)}.`,
        values: req.body,
      });
    }

    await db.query(
      `INSERT INTO payments (business_id, sale_id, amount, method, note)
       VALUES ($1,$2,$3,$4,$5)`,
      [business.id, sale.id, amount, method, note]
    );

    res.redirect(`/dashboard/sales/${sale.id}/receipt`);
  } catch (err) {
    next(err);
  }
});

// Debts page: all sales with outstanding balance > 0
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
       ORDER BY s.created_at DESC`,
      params
    );
    const open = sales
      .map(s => ({ ...s, balance: Number(s.total_amount) - Number(s.paid) }))
      .filter(s => s.balance > 0.001);

    // Group by customer (walk-ins grouped under one label)
    const groups = new Map();
    for (const s of open) {
      const key = s.is_walk_in
        ? '__walkin__'
        : (s.customer_phone || s.customer_name || '__unknown__');
      const label = s.is_walk_in
        ? 'Walk-in customers'
        : `${s.customer_name || 'Unnamed'}${s.customer_phone ? ' — ' + s.customer_phone : ''}`;
      if (!groups.has(key)) groups.set(key, { label, total: 0, sales: [] });
      const g = groups.get(key);
      g.total += s.balance;
      g.sales.push(s);
    }
    const debtors = Array.from(groups.values()).sort((a, b) => b.total - a.total);

    res.render('payments/debts', { business, debtors, openCount: open.length });
  } catch (err) {
    next(err);
  }
});

module.exports = router;