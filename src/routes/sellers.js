const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// Owner-only, premium-gated
function requireOwner(req, res, next) {
  if (!res.locals.isOwner) return res.status(404).send('Not found');
  if (!res.locals.planLimits.sellers) return res.redirect('/dashboard/billing?blocked=sellers');
  next();
}

router.get('/', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = res.locals.business;
    const { rows: sellers } = await db.query(
      `SELECT id, email, created_at FROM users
       WHERE business_id = $1 AND role = 'seller' ORDER BY created_at DESC`,
      [business.id]
    );
    const { rows: saleCounts } = await db.query(
      `SELECT seller_user_id, COUNT(*)::int AS n,
              COALESCE(SUM(total_amount),0) AS total
       FROM sales WHERE business_id = $1 AND seller_user_id IS NOT NULL
       GROUP BY seller_user_id`,
      [business.id]
    );
    const counts = new Map(saleCounts.map(r => [r.seller_user_id, { n: r.n, total: Number(r.total) }]));

    res.render('sellers/index', {
      business,
      sellers: sellers.map(s => ({ ...s, stats: counts.get(s.id) || { n: 0, total: 0 } })),
      error: req.query.error || null,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = res.locals.business;
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';

    if (!email || password.length < 6) {
      return res.redirect('/dashboard/sellers?error=' + encodeURIComponent(
        'Email and a password of at least 6 characters are required.'
      ));
    }
    const existing = await db.query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (existing.rowCount > 0) {
      return res.redirect('/dashboard/sellers?error=' + encodeURIComponent(
        'That email is already in use.'
      ));
    }

    const hash = await bcrypt.hash(password, 10);
    await db.query(
      `INSERT INTO users (email, password_hash, role, business_id)
       VALUES ($1, $2, 'seller', $3)`,
      [email, hash, business.id]
    );

    res.redirect('/dashboard/sellers');
  } catch (err) {
    next(err);
  }
});

router.post('/:id/delete', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = res.locals.business;
    await db.query(
      `DELETE FROM users WHERE id = $1 AND business_id = $2 AND role = 'seller'`,
      [req.params.id, business.id]
    );
    res.redirect('/dashboard/sellers');
  } catch (err) {
    next(err);
  }
});

module.exports = router;