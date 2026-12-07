const express = require('express');
const db = require('../db');

const router = express.Router();

// GET /marketplace — public product listing across all active businesses
router.get('/', async (req, res, next) => {
  try {
    const q = (req.query.q || '').trim();
    const platformCategoryId = req.query.category ? Number(req.query.category) : null;
    const businessId = req.query.shop ? Number(req.query.shop) : null;
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const perPage = 48;

    const params = [];
    const where = [
      'p.is_active = TRUE',
      'p.platform_category_id IS NOT NULL',
      "b.subscription_status <> 'cancelled'",
    ];

    if (q) {
      params.push(`%${q}%`);
      where.push(`(p.name ILIKE $${params.length} OR b.name ILIKE $${params.length})`);
    }
    if (platformCategoryId) {
      params.push(platformCategoryId);
      where.push(`p.platform_category_id = $${params.length}`);
    }
    if (businessId) {
      params.push(businessId);
      where.push(`b.id = $${params.length}`);
    }

    const whereSql = 'WHERE ' + where.join(' AND ');

    const countSql = `
      SELECT COUNT(*)::int AS n
      FROM products p
      JOIN businesses b ON b.id = p.business_id
      ${whereSql}
    `;
    const { rows: countRows } = await db.query(countSql, params);
    const total = countRows[0].n;

    params.push(perPage);
    params.push((page - 1) * perPage);

    const productsSql = `
      SELECT p.*, b.name AS business_name, b.slug AS business_slug,
             pc.name AS platform_category_name
      FROM products p
      JOIN businesses b ON b.id = p.business_id
      LEFT JOIN platform_categories pc ON pc.id = p.platform_category_id
      ${whereSql}
      ORDER BY p.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `;
    const { rows: products } = await db.query(productsSql, params);

    // Images for cards
    const ids = products.map((p) => p.id);
    const imagesByProduct = {};
    if (ids.length > 0) {
      const { rows: imgs } = await db.query(
        `SELECT product_id, url FROM product_images
         WHERE product_id = ANY($1::int[]) ORDER BY product_id, sort_order`,
        [ids]
      );
      imgs.forEach((r) => {
        (imagesByProduct[r.product_id] = imagesByProduct[r.product_id] || []).push(r.url);
      });
    }
    products.forEach((p) => {
      p.images = (imagesByProduct[p.id] || []).map((u) => ({ url: u }));
      if (p.images.length === 0 && p.image_url) p.images = [{ url: p.image_url }];
    });

    const { rows: platformCategories } = await db.query(
      'SELECT * FROM platform_categories ORDER BY name'
    );
    const { rows: shops } = await db.query(
      `SELECT id, name, slug FROM businesses
       WHERE subscription_status <> 'cancelled' ORDER BY name`
    );

    const totalPages = Math.max(1, Math.ceil(total / perPage));

    // Group products by platform category (used when no filter is active)
    const grouped = {};
    products.forEach((p) => {
      const catName = p.platform_category_name || 'Other';
      if (!grouped[catName]) grouped[catName] = [];
      grouped[catName].push(p);
    });
    const categoryOrder = [
      'Food & Beverage',
      'Electronics',
      'Clothing & Fashion',
      'Hardware',
      'Home & Living',
      'Health & Beauty',
      'Stationery & Books',
      'Agriculture',
      'Services',
      'Other',
    ];
    const groupedList = categoryOrder
      .filter((c) => grouped[c] && grouped[c].length > 0)
      .map((c) => ({ name: c, products: grouped[c] }))
      .concat(
        Object.keys(grouped)
          .filter((c) => !categoryOrder.includes(c))
          .map((c) => ({ name: c, products: grouped[c] }))
      );

    res.render('marketplace/index', {
      req,
      products,
      groupedList,
      platformCategories,
      shops,
      q,
      platformCategoryId: platformCategoryId || '',
      businessId: businessId || '',
      page,
      totalPages,
      total,
      searchActive: !!(q || platformCategoryId || businessId),
    });
  } catch (err) {
    next(err);
  }
});

// POST /marketplace/order — a cart from potentially multiple shops
router.post('/order', async (req, res, next) => {
  const client = await db.connect();
  try {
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
      return res.redirect('/marketplace?orderError=' + encodeURIComponent('Add at least one item.'));
    }
    if (!customerName || !customerPhone) {
      return res.redirect('/marketplace?orderError=' + encodeURIComponent('Name and phone are required.'));
    }

    const productIds = items.map((i) => Number(i.product_id)).filter(Boolean);
    const { rows: productRows } = await client.query(
      `SELECT p.*, b.name AS business_name, b.slug AS business_slug, b.whatsapp AS business_whatsapp
       FROM products p JOIN businesses b ON b.id = p.business_id
       WHERE p.id = ANY($1::int[]) AND p.is_active = TRUE AND b.subscription_status <> 'cancelled'`,
      [productIds]
    );
    const productMap = new Map(productRows.map((p) => [p.id, p]));

    // Group prepared items by business
    const byBusiness = new Map();
    let grandTotal = 0;

    for (const item of items) {
      const p = productMap.get(Number(item.product_id));
      if (!p) continue;
      const qty = Math.max(1, parseInt(item.quantity, 10) || 0);
      const lineTotal = Number(p.price) * qty;
      grandTotal += lineTotal;
      if (!byBusiness.has(p.business_id)) {
        byBusiness.set(p.business_id, {
          business: {
            id: p.business_id,
            name: p.business_name,
            slug: p.business_slug,
            whatsapp: p.business_whatsapp,
          },
          items: [],
        });
      }
      byBusiness.get(p.business_id).items.push({ p, qty, lineTotal });
    }

    if (byBusiness.size === 0) {
      return res.redirect('/marketplace?orderError=' + encodeURIComponent('No valid items.'));
    }

    await client.query('BEGIN');
    const { rows: grpRows } = await client.query(
      `INSERT INTO order_groups (customer_name, customer_phone, note)
       VALUES ($1,$2,$3) RETURNING id`,
      [customerName, customerPhone, note]
    );
    const groupId = grpRows[0].id;

    const createdOrders = [];
    for (const { business, items: shopItems } of byBusiness.values()) {
      const { rows: oRows } = await client.query(
        `INSERT INTO orders (business_id, customer_name, customer_phone, note, group_id)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [business.id, customerName, customerPhone, note, groupId]
      );
      const orderId = oRows[0].id;
      for (const { p, qty, lineTotal } of shopItems) {
        await client.query(
          `INSERT INTO order_items (order_id, product_id, product_name_snapshot, unit_price_snapshot, quantity, line_total)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [orderId, p.id, p.name, p.price, qty, lineTotal]
        );
      }
      createdOrders.push({
        id: orderId,
        business_name: business.name,
        business_whatsapp: business.whatsapp || null,
        item_count: shopItems.length,
        total: shopItems.reduce((s, i) => s + i.lineTotal, 0),
      });
    }
    await client.query('COMMIT');

    res.render('marketplace/confirmation', {
      customerName,
      customerPhone,
      grandTotal,
      createdOrders,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;