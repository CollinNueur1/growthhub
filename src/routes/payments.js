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

// Debts page: all sales with outstanding balance greater than 0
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
      if (!groups.has(key)) {
        groups.set(key, {
          label,
          phone: s.is_walk_in ? null : (s.customer_phone || null),
          name: s.customer_name || null,
          total: 0,
          sales: [],
        });
      }
      const g = groups.get(key);
      g.total += s.balance;
      g.sales.push(s);
    }
    const debtors = Array.from(groups.values()).sort((a, b) => b.total - a.total);

    // Build a WhatsApp reminder URL per group (only when phone is available and not a walk-in group)
    function waPhone(raw) {
      if (!raw) return '';
      const digits = String(raw).replace(/[^0-9]/g, '');
      if (!digits) return '';
      if (digits.startsWith('0') && digits.length >= 10) return '256' + digits.slice(1);
      return digits;
    }

    function buildReminderMessage(business, group) {
      const lines = [];
      const greetingName = group.name ? group.name : 'there';
      lines.push(`Hello ${greetingName},`);
      lines.push('');
      lines.push(`This is ${business.name}.`);
      lines.push('');
      if (group.sales.length === 1) {
        const s = group.sales[0];
        lines.push(`You have an outstanding balance of UGX ${group.total.toFixed(0)} on your purchase from ${new Date(s.created_at).toLocaleDateString()}.`);
      } else {
        lines.push(`You have an outstanding balance of UGX ${group.total.toFixed(0)} across ${group.sales.length} purchases:`);
        group.sales.forEach(s => {
          lines.push(`• ${new Date(s.created_at).toLocaleDateString()} — UGX ${s.balance.toFixed(0)} (sale #${s.id})`);
        });
      }
      lines.push('');
      lines.push('Could you let us know when you plan to settle it?');
      lines.push('');
      lines.push('Thank you.');
      return lines.join('\n');
    }

    debtors.forEach(g => {
      if (g.phone && !g.label.startsWith('Walk-in')) {
        const num = waPhone(g.phone);
        g.waUrl = num
          ? `https://wa.me/${num}?text=${encodeURIComponent(buildReminderMessage(business, g))}`
          : null;
      } else {
        g.waUrl = null;
      }
    });

    res.render('payments/debts', { business, debtors, openCount: open.length, isSeller: res.locals.isSeller });
  } catch (err) {
    next(err);
  }
});

module.exports = router;