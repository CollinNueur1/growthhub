const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { blockIfPaused } = require('../middleware/paused');
const { requireOwner } = require('../middleware/owner');
const { recordMovement, statusOf } = require('../stock');

const router = express.Router();

async function getBusiness(userId) {
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  return rows[0];
}

// Inventory list with search + category filter
router.get('/', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const q = (req.query.q || '').trim();
    const categoryId = req.query.category ? Number(req.query.category) : null;

    const params = [business.id];
    let where = 'p.business_id = $1';
    if (q) {
      params.push(`%${q}%`);
      where += ` AND p.name ILIKE $${params.length}`;
    }
    if (categoryId) {
      params.push(categoryId);
      where += ` AND p.category_id = $${params.length}`;
    }

    const { rows: products } = await db.query(
      `SELECT p.*,
              c.name AS category_name,
              COALESCE((SELECT SUM(-sm.qty_change) FROM stock_movements sm
                        WHERE sm.product_id = p.id AND sm.type = 'sale'), 0)::int AS units_sold
       FROM products p
       LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE ${where}
       ORDER BY p.name`,
      params
    );

    const { rows: categories } = await db.query(
      'SELECT * FROM product_categories WHERE business_id = $1 ORDER BY name',
      [business.id]
    );

    const decorated = products.map(p => ({ ...p, status: statusOf(p) }));

    res.render('inventory/list', {
      business, products: decorated, categories,
      q, categoryId: categoryId || '',
    });
  } catch (err) {
    next(err);
  }
});

// Restock form + movement history
router.get('/:id/restock', requireAuth, requireOwner, async (req, res, next) => {
  try {
    if (!res.locals.planLimits || !res.locals.planLimits.inventory) {
      return res.redirect('/dashboard/billing?blocked=inventory');
    }

    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const { rows } = await db.query(
      `SELECT p.*, c.name AS category_name
       FROM products p LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE p.id = $1 AND p.business_id = $2`,
      [req.params.id, business.id]
    );
    const product = rows[0];
    if (!product) return res.status(404).send('Product not found');

    const { rows: movements } = await db.query(
      `SELECT * FROM stock_movements WHERE product_id = $1
       ORDER BY created_at DESC, id DESC LIMIT 50`,
      [product.id]
    );

    res.render('inventory/restock', { business, product, movements, error: null, values: {} });
  } catch (err) {
    next(err);
  }
});

// Restock submit
router.post('/:id/restock', requireAuth, requireOwner, blockIfPaused, async (req, res, next) => {
  if (!res.locals.planLimits || !res.locals.planLimits.inventory) {
    return res.redirect('/dashboard/billing?blocked=inventory');
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const business = await getBusiness(req.session.userId);
    if (!business) {
      await client.query('ROLLBACK');
      return res.redirect('/dashboard/business/new');
    }

    const { rows } = await client.query(
      `SELECT p.*, c.name AS category_name
       FROM products p LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE p.id = $1 AND p.business_id = $2`,
      [req.params.id, business.id]
    );
    const product = rows[0];
    if (!product) {
      await client.query('ROLLBACK');
      return res.status(404).send('Product not found');
    }

    let qty;
    let unitCost;
    let numSets = null;
    let setCost = null;

    if (product.is_set && product.items_per_set) {
      numSets = parseInt(req.body.num_sets, 10);
      setCost = Number(req.body.set_cost);
      if (!numSets || numSets <= 0 || !Number.isFinite(setCost) || setCost < 0) {
        const { rows: movements } = await client.query(
          'SELECT * FROM stock_movements WHERE product_id = $1 ORDER BY created_at DESC LIMIT 50',
          [product.id]
        );
        await client.query('ROLLBACK');
        return res.render('inventory/restock', {
          business, product, movements,
          error: 'Enter number of sets and a valid set cost.',
          values: req.body,
        });
      }
      qty = numSets * product.items_per_set;
      unitCost = Number((setCost / product.items_per_set).toFixed(2));
    } else {
      qty = parseInt(req.body.qty, 10);
      if (!qty || qty <= 0) {
        const { rows: movements } = await client.query(
          'SELECT * FROM stock_movements WHERE product_id = $1 ORDER BY created_at DESC LIMIT 50',
          [product.id]
        );
        await client.query('ROLLBACK');
        return res.render('inventory/restock', {
          business, product, movements,
          error: 'Enter a quantity greater than zero.',
          values: req.body,
        });
      }
      unitCost = req.body.unit_cost !== ''
        ? Number(req.body.unit_cost)
        : Number(product.cost_price);
    }

    const noteText = (req.body.note || '').trim()
      || (product.is_set && product.items_per_set
           ? `${numSets} sets of ${product.items_per_set}`
           : null);

    await recordMovement(client, {
      businessId: business.id,
      productId: product.id,
      type: 'restock',
      qtyChange: qty,
      unitCost,
      note: noteText,
    });

    if (req.body.update_cost === 'on' && unitCost > 0) {
      if (product.is_set && product.items_per_set) {
        await client.query(
          'UPDATE products SET cost_price = $1, set_cost = $2 WHERE id = $3',
          [unitCost, setCost, product.id]
        );
      } else {
        await client.query(
          'UPDATE products SET cost_price = $1 WHERE id = $2',
          [unitCost, product.id]
        );
      }
    }

    await client.query('COMMIT');
    res.redirect('/dashboard/inventory');
  } catch (err) {
    await client.query('ROLLBACK');
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;