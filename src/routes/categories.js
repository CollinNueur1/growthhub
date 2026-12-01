const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { blockIfPaused } = require('../middleware/paused');
const { requireOwner } = require('../middleware/owner');

const router = express.Router();

async function getBusiness(userId) {
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  return rows[0];
}

router.get('/', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const [p, e] = await Promise.all([
      db.query(
        `SELECT c.*, COUNT(p.id)::int AS product_count
         FROM product_categories c
         LEFT JOIN products p ON p.category_id = c.id
         WHERE c.business_id = $1
         GROUP BY c.id ORDER BY c.name`,
        [business.id]
      ),
      db.query(
        'SELECT * FROM expense_categories WHERE business_id = $1 ORDER BY name',
        [business.id]
      ),
    ]);

    res.render('categories/index', {
      business,
      productCategories: p.rows,
      expenseCategories: e.rows,
      error: req.query.error || null,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/product', requireAuth, requireOwner, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');
    const name = (req.body.name || '').trim();
    if (!name) return res.redirect('/dashboard/categories');
    await db.query(
      'INSERT INTO product_categories (business_id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [business.id, name]
    );
    res.redirect('/dashboard/categories');
  } catch (err) {
    next(err);
  }
});

router.post('/product/:id/delete', requireAuth, requireOwner, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const used = await db.query(
      'SELECT COUNT(*)::int AS n FROM products WHERE category_id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    if (used.rows[0].n > 0) {
      return res.redirect('/dashboard/categories?error=' + encodeURIComponent(
        'Cannot delete: products still use this category. Reassign them first.'
      ));
    }
    await db.query(
      'DELETE FROM product_categories WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    res.redirect('/dashboard/categories');
  } catch (err) {
    next(err);
  }
});

router.post('/expense', requireAuth, requireOwner, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');
    const name = (req.body.name || '').trim();
    if (!name) return res.redirect('/dashboard/categories');
    await db.query(
      'INSERT INTO expense_categories (business_id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [business.id, name]
    );
    res.redirect('/dashboard/categories');
  } catch (err) {
    next(err);
  }
});

router.post('/expense/:id/delete', requireAuth, requireOwner, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');
    // expenses.category is free text; we don't block deletion (historical records keep the text).
    await db.query(
      'DELETE FROM expense_categories WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    res.redirect('/dashboard/categories');
  } catch (err) {
    next(err);
  }
});

module.exports = router;