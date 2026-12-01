const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res, next) => {
  try {
    if (res.locals.isSeller) return res.redirect('/dashboard');
    const business = res.locals.business;
    if (!business) return res.redirect('/dashboard/business/new');

    const { rows: orders } = await db.query(
      `SELECT o.*,
              (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
              (SELECT COALESCE(SUM(line_total), 0) FROM order_items oi WHERE oi.order_id = o.id) AS total
       FROM orders o
       WHERE o.business_id = $1
       ORDER BY o.created_at DESC LIMIT 200`,
      [business.id]
    );

    res.render('orders/list', { business, orders, notice: req.query.notice || null });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    if (res.locals.isSeller) return res.redirect('/dashboard');
    const business = res.locals.business;
    if (!business) return res.redirect('/dashboard/business/new');

    const { rows: oRows } = await db.query(
      'SELECT * FROM orders WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    const order = oRows[0];
    if (!order) return res.status(404).send('Order not found');

    const { rows: items } = await db.query(
      `SELECT oi.*, p.stock_qty AS current_stock
       FROM order_items oi
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE oi.order_id = $1 ORDER BY oi.id`,
      [order.id]
    );

    res.render('orders/detail', { business, order, items });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/status', requireAuth, async (req, res, next) => {
  try {
    if (res.locals.isSeller) return res.redirect('/dashboard');
    const business = res.locals.business;
    if (!business) return res.redirect('/dashboard/business/new');

    const status = req.body.status;
    if (!['new', 'contacted', 'fulfilled', 'cancelled'].includes(status)) {
      return res.redirect('/dashboard/orders');
    }

    await db.query(
      'UPDATE orders SET status = $1 WHERE id = $2 AND business_id = $3',
      [status, req.params.id, business.id]
    );

    res.redirect('/dashboard/orders?notice=' + encodeURIComponent('Order updated.'));
  } catch (err) {
    next(err);
  }
});

module.exports = router;