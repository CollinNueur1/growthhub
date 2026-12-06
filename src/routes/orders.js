const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

function phoneForWa(raw) {
  if (!raw) return '';
  // strip all non-digits; if starts with 0 and country is 256, replace leading 0 with 256
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (!digits) return '';
  // Uganda default: 07XXXXXXXX → 2567XXXXXXXX
  if (digits.startsWith('0') && digits.length >= 10) {
    return '256' + digits.slice(1);
  }
  return digits;
}

function buildOrderMessage(order, business, itemsCount) {
  const lines = [];
  lines.push(`Hello ${order.customer_name},`);
  lines.push('');
  lines.push(`This is ${business.name} on GrowthHub.`);
  lines.push(`You placed an order (#${order.id}${order.group_id ? ', part of group #' + order.group_id : ''}) with ${itemsCount} item${itemsCount === 1 ? '' : 's'}.`);
  lines.push('');
  lines.push('Could you confirm the items and how you would like to receive them?');
  lines.push('');
  lines.push('Thank you!');
  return lines.join('\n');
}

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

    const decorated = orders.map(o => {
      const wa = o.customer_phone
        ? `https://wa.me/${phoneForWa(o.customer_phone)}?text=${encodeURIComponent(buildOrderMessage(o, business, o.item_count))}`
        : null;
      return { ...o, waUrl: wa };
    });

    res.render('orders/list', { business, orders: decorated, notice: req.query.notice || null });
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

    const waUrl = order.customer_phone
      ? `https://wa.me/${phoneForWa(order.customer_phone)}?text=${encodeURIComponent(buildOrderMessage(order, business, items.length))}`
      : null;

    res.render('orders/detail', { business, order, items, waUrl });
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