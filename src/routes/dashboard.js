const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { seedIfEmpty } = require('../seedCategories');

const router = express.Router();

function slugify(input) {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'business';
}

// Paused account details page
router.get('/paused', requireAuth, async (req, res) => {
  if (!res.locals.paused) return res.redirect('/dashboard');
  res.render('dashboard/paused');
});

// Dashboard home: business + stats + alerts
router.get('/', requireAuth, async (req, res, next) => {
  try {
    // Seller gets a stripped dashboard scoped to their own sales
    if (res.locals.isSeller) {
      const business = res.locals.business;
      if (!business) return res.status(404).send('Business not found');

      const [todaySales, recentSales] = await Promise.all([
        db.query(
          `SELECT COALESCE(SUM(total_amount),0) AS total, COUNT(*)::int AS n
           FROM sales
           WHERE business_id = $1 AND seller_user_id = $2
             AND created_at >= date_trunc('day', now())`,
          [business.id, req.session.userId]
        ),
        db.query(
          `SELECT s.id, s.total_amount, s.created_at, s.customer_name, s.is_walk_in,
                  COALESCE((SELECT SUM(amount) FROM payments p WHERE p.sale_id = s.id),0) AS paid
           FROM sales s
           WHERE s.business_id = $1 AND s.seller_user_id = $2
           ORDER BY s.created_at DESC
           LIMIT 8`,
          [business.id, req.session.userId]
        ),
      ]);

      return res.render('dashboard/seller', {
        business,
        todayTotal: Number(todaySales.rows[0].total),
        todayCount: todaySales.rows[0].n,
        recentSales: recentSales.rows.map(s => ({
          ...s,
          balance: Number(s.total_amount) - Number(s.paid),
        })),
      });
    }

    // Owner dashboard
    const { rows: bizRows } = await db.query(
      'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
      [req.session.userId]
    );
    const business = bizRows[0] || null;
    if (!business) {
      return res.render('dashboard/home', {
        business: null,
        stats: null,
        storefrontUrl: null,
        newOrders: 0,
      });
    }

    const [
      todaySales,
      monthSales,
      debts,
      lowStock,
      outStock,
      recentSales,
      newOrders,
    ] = await Promise.all([
      db.query(
        `SELECT COALESCE(SUM(total_amount),0) AS total, COUNT(*)::int AS n
         FROM sales
         WHERE business_id = $1 AND created_at >= date_trunc('day', now())`,
        [business.id]
      ),
      db.query(
        `SELECT COALESCE(SUM(total_amount),0) AS total, COUNT(*)::int AS n
         FROM sales
         WHERE business_id = $1
           AND created_at >= date_trunc('month', now())
           AND created_at <  date_trunc('month', now()) + interval '1 month'`,
        [business.id]
      ),
      db.query(
        `SELECT COALESCE(SUM(s.total_amount - COALESCE(paid,0)),0) AS total,
                COUNT(*)::int AS n
         FROM sales s
         LEFT JOIN (SELECT sale_id, SUM(amount) AS paid FROM payments GROUP BY sale_id) p
           ON p.sale_id = s.id
         WHERE s.business_id = $1
           AND s.total_amount - COALESCE(paid,0) > 0.001`,
        [business.id]
      ),
      db.query(
        `SELECT id, name, stock_qty, low_stock_threshold
         FROM products
         WHERE business_id = $1 AND is_active = TRUE
           AND stock_qty > 0 AND stock_qty <= low_stock_threshold
         ORDER BY stock_qty ASC, name ASC
         LIMIT 20`,
        [business.id]
      ),
      db.query(
        `SELECT id, name, stock_qty
         FROM products
         WHERE business_id = $1 AND is_active = TRUE AND stock_qty <= 0
         ORDER BY name ASC
         LIMIT 20`,
        [business.id]
      ),
      db.query(
        `SELECT s.id, s.total_amount, s.created_at, s.customer_name, s.is_walk_in,
                COALESCE((SELECT SUM(amount) FROM payments p WHERE p.sale_id = s.id),0) AS paid
         FROM sales s
         WHERE s.business_id = $1
         ORDER BY s.created_at DESC
         LIMIT 8`,
        [business.id]
      ),
      db.query(
        "SELECT COUNT(*)::int AS n FROM orders WHERE business_id = $1 AND status = 'new'",
        [business.id]
      ),
    ]);

    const stats = {
      todayTotal: Number(todaySales.rows[0].total),
      todayCount: todaySales.rows[0].n,
      monthTotal: Number(monthSales.rows[0].total),
      monthCount: monthSales.rows[0].n,
      debtsTotal: Number(debts.rows[0].total),
      debtsCount: debts.rows[0].n,
      lowStockCount: lowStock.rows.length,
      outStockCount: outStock.rows.length,
    };

    const storefrontUrl = `${req.protocol}://${req.get('host')}/b/${business.slug}`;

    res.render('dashboard/home', {
      business,
      storefrontUrl,
      stats,
      lowStock: lowStock.rows,
      outStock: outStock.rows,
      recentSales: recentSales.rows.map(s => ({
        ...s,
        balance: Number(s.total_amount) - Number(s.paid),
      })),
      newOrders: newOrders.rows[0].n,
    });
  } catch (err) {
    next(err);
  }
});

// Show create-business form (only if user has none yet)
router.get('/business/new', requireAuth, async (req, res, next) => {
  try {
    const { rowCount } = await db.query(
      'SELECT 1 FROM businesses WHERE owner_user_id = $1',
      [req.session.userId]
    );
    if (rowCount > 0) return res.redirect('/dashboard');
    res.render('dashboard/create-business', { error: null, values: {} });
  } catch (err) {
    next(err);
  }
});

// Create business
router.post('/business', requireAuth, async (req, res, next) => {
  try {
    const existing = await db.query(
      'SELECT 1 FROM businesses WHERE owner_user_id = $1',
      [req.session.userId]
    );
    if (existing.rowCount > 0) return res.redirect('/dashboard');

    const name = (req.body.name || '').trim();
    if (!name) {
      return res.render('dashboard/create-business', {
        error: 'Business name is required.',
        values: req.body,
      });
    }

    const baseSlug = slugify(name);
    let slug = baseSlug;
    let n = 1;
    // ensure unique slug
    while (true) {
      const clash = await db.query('SELECT 1 FROM businesses WHERE slug = $1', [slug]);
      if (clash.rowCount === 0) break;
      n += 1;
      slug = `${baseSlug}-${n}`;
    }

    await db.query(
      `INSERT INTO businesses
        (owner_user_id, name, slug, phone, whatsapp, description, address)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        req.session.userId,
        name,
        slug,
        (req.body.phone || '').trim() || null,
        (req.body.whatsapp || '').trim() || null,
        (req.body.description || '').trim() || null,
        (req.body.address || '').trim() || null,
      ]
    );

    const { rows: bizRows } = await db.query(
      'SELECT id FROM businesses WHERE owner_user_id = $1 ORDER BY id DESC LIMIT 1',
      [req.session.userId]
    );
    if (bizRows[0]) await seedIfEmpty(bizRows[0].id);

    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

module.exports = router;