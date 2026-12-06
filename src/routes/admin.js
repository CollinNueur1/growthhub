const express = require('express');
const db = require('../db');
const { requireAdmin } = require('../middleware/admin');

const router = express.Router();

router.use(requireAdmin);

// List businesses
router.get('/', async (req, res, next) => {
  try {
    const { rows: businesses } = await db.query(
      `SELECT b.*, u.email AS owner_email,
              (SELECT COUNT(*)::int FROM products p WHERE p.business_id = b.id) AS product_count,
              (SELECT COUNT(*)::int FROM sales s WHERE s.business_id = b.id) AS sale_count
       FROM businesses b
       JOIN users u ON u.id = b.owner_user_id
       ORDER BY b.created_at DESC`
    );

    const summary = {
      total: businesses.length,
      trial: businesses.filter(b => b.plan === 'trial').length,
      premium: businesses.filter(b => b.plan === 'premium').length,
      free: businesses.filter(b => b.plan === 'free').length,
    };

    const { rows: feedback } = await db.query(
      `SELECT f.*, b.name AS business_name, u.email AS user_email
       FROM feedback f
       LEFT JOIN businesses b ON b.id = f.business_id
       LEFT JOIN users u ON u.id = f.user_id
       ORDER BY f.created_at DESC LIMIT 100`
    );

    const { rows: resetRequests } = await db.query(
      `SELECT pr.id, pr.token, pr.expires_at, pr.created_at, u.email
       FROM password_resets pr
       JOIN users u ON u.id = pr.user_id
       WHERE pr.used_at IS NULL AND pr.expires_at > now()
       ORDER BY pr.created_at DESC`
    );

    res.render('admin/businesses', {
      req,
      businesses,
      summary,
      feedback,
      resetRequests,
      notice: req.query.notice || null,
    });
  } catch (err) {
    next(err);
  }
});

// Extend trial by N months (default 1 = 30 days)
router.post('/businesses/:id/extend-trial', async (req, res, next) => {
  try {
    const months = parseInt(req.body.months || '1', 10) || 1;
    const days = months * 30;
    const { rows } = await db.query(
      `UPDATE businesses
       SET trial_ends_at = GREATEST(COALESCE(trial_ends_at, now()), now()) + ($1 || ' days')::interval,
           plan = 'trial',
           subscription_status = 'active'
       WHERE id = $2
       RETURNING name`,
      [days, req.params.id]
    );
    if (!rows[0]) return res.status(404).send('Business not found');
    res.redirect('/admin?notice=' + encodeURIComponent(
      `Trial for ${rows[0].name} extended by ${months} month(s).`
    ));
  } catch (err) {
    next(err);
  }
});

// Activate premium for N months (default 1 = 30 days)
router.post('/businesses/:id/activate-premium', async (req, res, next) => {
  try {
    const months = parseInt(req.body.months || '1', 10) || 1;
    const days = months * 30;
    const { rows } = await db.query(
      `UPDATE businesses
       SET plan = 'premium',
           subscription_status = 'active',
           subscription_ends_at = GREATEST(COALESCE(subscription_ends_at, now()), now()) + ($1 || ' days')::interval
       WHERE id = $2
       RETURNING name`,
      [days, req.params.id]
    );
    if (!rows[0]) return res.status(404).send('Business not found');
    res.redirect('/admin?notice=' + encodeURIComponent(
      `Premium activated for ${rows[0].name} for ${months} month(s).`
    ));
  } catch (err) {
    next(err);
  }
});

// Downgrade to free
router.post('/businesses/:id/downgrade', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `UPDATE businesses
       SET plan = 'free', subscription_status = 'expired', subscription_ends_at = NULL
       WHERE id = $1
       RETURNING name`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).send('Business not found');
    res.redirect('/admin?notice=' + encodeURIComponent(
      `${rows[0].name} has been downgraded to the free plan.`
    ));
  } catch (err) {
    next(err);
  }
});

// Deactivate business (sets a flag we can check everywhere; we use subscription_status 'cancelled')
router.post('/businesses/:id/deactivate', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `UPDATE businesses
       SET subscription_status = 'cancelled'
       WHERE id = $1
       RETURNING name`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).send('Business not found');
    res.redirect('/admin?notice=' + encodeURIComponent(
      `${rows[0].name} has been deactivated.`
    ));
  } catch (err) {
    next(err);
  }
});

// Reactivate (back to active)
router.post('/businesses/:id/reactivate', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `UPDATE businesses
       SET subscription_status = 'active'
       WHERE id = $1
       RETURNING name`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).send('Business not found');
    res.redirect('/admin?notice=' + encodeURIComponent(
      `${rows[0].name} has been reactivated.`
    ));
  } catch (err) {
    next(err);
  }
});

module.exports = router;