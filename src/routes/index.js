const express = require('express');
const router = express.Router();
const db = require('../db');

router.get('/', async (req, res, next) => {
  try {
    const [biz, prod, sale] = await Promise.all([
      db.query('SELECT count(*)::int AS n FROM businesses'),
      db.query('SELECT count(*)::int AS n FROM products WHERE is_active = TRUE'),
      db.query('SELECT count(*)::int AS n FROM sales'),
    ]);
    res.render('home', {
      businessCount: biz.rows[0].n,
      productCount: prod.rows[0].n,
      saleCount: sale.rows[0].n,
    });
  } catch (err) {
    next(err);
  }
});

// Public business storefront (shows active items even if stock_qty is 0; hides disabled items)
router.get('/b/:slug', async (req, res, next) => {
  try {
    const { rows } = await db.query('SELECT * FROM businesses WHERE slug = $1', [req.params.slug]);
    const business = rows[0];
    if (!business) return res.status(404).send('Business not found');

    const { rows: products } = await db.query(
      `SELECT p.*,
              COALESCE(
                (SELECT json_agg(json_build_object('url', url) ORDER BY sort_order)
                 FROM product_images WHERE product_id = p.id),
                '[]'::json
              ) AS images
       FROM products p
       WHERE p.business_id = $1 AND p.is_active = TRUE
       ORDER BY p.created_at DESC`,
      [business.id]
    );

    products.forEach(p => {
      if ((!p.images || p.images.length === 0) && p.image_url) {
        p.images = [{ url: p.image_url }];
      }
    });

    res.render('storefront', { req, business, products, storefrontBusiness: business });
  } catch (err) {
    next(err);
  }
});

// Public: submit an order for a business
router.post('/b/:slug/orders', async (req, res, next) => {
  try {
    const { rows: bizRows } = await db.query('SELECT * FROM businesses WHERE slug = $1', [req.params.slug]);
    const business = bizRows[0];
    if (!business) return res.status(404).send('Business not found');

    const customerName = (req.body.customer_name || '').trim();
    const customerPhone = (req.body.customer_phone || '').trim();
    const note = (req.body.note || '').trim() || null;

    let items = req.body.items;
    if (typeof items === 'string') {
      try {
        items = JSON.parse(items);
      } catch {
        items = [];
      }
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.redirect(`/b/${business.slug}?orderError=` + encodeURIComponent('Add at least one item.'));
    }
    if (!customerName || !customerPhone) {
      return res.redirect(`/b/${business.slug}?orderError=` + encodeURIComponent('Name and phone are required.'));
    }

    const productIds = items.map(i => Number(i.product_id)).filter(Boolean);
    const { rows: productRows } = await db.query(
      `SELECT * FROM products WHERE business_id = $1 AND id = ANY($2::int[])`,
      [business.id, productIds]
    );
    const productMap = new Map(productRows.map(p => [p.id, p]));

    const prepared = [];
    for (const item of items) {
      const p = productMap.get(Number(item.product_id));
      if (!p) continue;
      const qty = Math.max(1, parseInt(item.quantity, 10) || 0);
      const unitPrice = Number(p.price) || 0;
      const lineTotal = Number((unitPrice * qty).toFixed(2));
      prepared.push({ p, qty, unitPrice, lineTotal });
    }

    if (prepared.length === 0) {
      return res.redirect(`/b/${business.slug}?orderError=` + encodeURIComponent('No valid items.'));
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const { rows: orderRows } = await client.query(
        `INSERT INTO orders (business_id, customer_name, customer_phone, note)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [business.id, customerName, customerPhone, note]
      );
      const orderId = orderRows[0].id;

      for (const { p, qty, unitPrice, lineTotal } of prepared) {
        await client.query(
          `INSERT INTO order_items
             (order_id, product_id, product_name_snapshot, unit_price_snapshot, quantity, line_total)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [orderId, p.id, p.name, unitPrice, qty, lineTotal]
        );
      }

      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    res.redirect(`/b/${business.slug}?orderPlaced=1`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;