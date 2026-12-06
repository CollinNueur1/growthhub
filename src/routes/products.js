const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { blockIfPaused } = require('../middleware/paused');
const { requireOwner } = require('../middleware/owner');
const { productUpload } = require('../upload');
const { recordMovement } = require('../stock');
const { limitsFor } = require('../plan');
const { uploadProductImage } = require('../supabaseStorage');

const router = express.Router();

async function getBusiness(userId) {
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  return rows[0];
}

async function loadCategories(businessId) {
  const { rows } = await db.query(
    'SELECT * FROM product_categories WHERE business_id = $1 ORDER BY name',
    [businessId]
  );
  return rows;
}

async function loadPlatformCategories() {
  const { rows } = await db.query('SELECT * FROM platform_categories ORDER BY name');
  return rows;
}

async function hasReachedProductLimit(business) {
  if (!business) return false;
  const limits = limitsFor(business.plan);
  if (limits.products === Infinity) return false;
  const { rows } = await db.query(
    'SELECT COUNT(*)::int AS n FROM products WHERE business_id = $1',
    [business.id]
  );
  return rows[0].n >= limits.products;
}

async function storeUploadedImages(files, businessId) {
  const urls = [];
  for (const file of files) {
    const url = await uploadProductImage(file, businessId);
    urls.push(url);
  }
  return urls;
}

// List products for the logged-in business
router.get('/', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const { rows: products } = await db.query(
      `SELECT p.*,
              COALESCE(
                (SELECT json_agg(json_build_object('url', url) ORDER BY sort_order)
                 FROM product_images WHERE product_id = p.id),
                '[]'::json
              ) AS images
       FROM products p WHERE p.business_id = $1 ORDER BY p.created_at DESC`,
      [business.id]
    );

    products.forEach(p => {
      if ((!p.images || p.images.length === 0) && p.image_url) {
        p.images = [{ url: p.image_url }];
      }
    });

    res.render('products/list', { business, products });
  } catch (err) {
    next(err);
  }
});

// New product form
router.get('/new', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    if (await hasReachedProductLimit(business)) {
      return res.redirect('/dashboard/billing?blocked=products');
    }

    const [categories, platformCategories] = await Promise.all([
      loadCategories(business.id),
      loadPlatformCategories(),
    ]);
    res.render('products/form', {
      business,
      product: null,
      categories,
      platformCategories,
      error: null,
      values: {},
    });
  } catch (err) {
    next(err);
  }
});

// Create product
router.post('/', requireAuth, requireOwner, blockIfPaused, productUpload.array('images', 6), async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    if (await hasReachedProductLimit(business)) {
      return res.redirect('/dashboard/billing?blocked=products');
    }

    const name = (req.body.name || '').trim();
    if (!name) {
      const [categories, platformCategories] = await Promise.all([
        loadCategories(business.id),
        loadPlatformCategories(),
      ]);
      return res.render('products/form', {
        business,
        product: null,
        categories,
        platformCategories,
        error: 'Product name is required.',
        values: req.body,
      });
    }

    const price = Number(req.body.price || 0);
    const rawThreshold = parseInt(req.body.low_stock_threshold || '5', 10);
    const threshold = Number.isNaN(rawThreshold) ? 5 : rawThreshold;

    const isSet = req.body.is_set === 'on' || req.body.is_set === 'true';
    let itemsPerSet = null;
    let setCost = null;
    let initialStock = parseInt(req.body.stock_qty || '0', 10) || 0;
    let costPrice = Number(req.body.cost_price || 0);

    if (isSet) {
      itemsPerSet = parseInt(req.body.items_per_set || '0', 10) || 0;
      setCost = Number(req.body.set_cost || 0);
      const numSets = parseInt(req.body.num_sets || '0', 10) || 0;
      if (itemsPerSet < 1) {
        const [categories, platformCategories] = await Promise.all([
          loadCategories(business.id),
          loadPlatformCategories(),
        ]);
        return res.render('products/form', {
          business,
          product: null,
          categories,
          platformCategories,
          error: 'Items per set must be at least 1.',
          values: req.body,
        });
      }
      initialStock = numSets * itemsPerSet;
      costPrice = Number((setCost / itemsPerSet).toFixed(2));
    }

    const categoryId = req.body.category_id ? Number(req.body.category_id) : null;
    const platformCategoryId = req.body.platform_category_id ? Number(req.body.platform_category_id) : null;
    const barcode = (req.body.barcode || '').trim() || null;
    const files = req.files || [];
    const uploadedUrls = await storeUploadedImages(files, business.id);
    const image_url = uploadedUrls[0] || null;

    let productId;
    try {
      const { rows: ins } = await db.query(
        `INSERT INTO products
           (business_id, name, description, image_url, price, cost_price,
            stock_qty, category_id, low_stock_threshold, barcode,
            is_set, items_per_set, set_cost, platform_category_id, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10,$11,$12,$13,TRUE)
         RETURNING id`,
        [
          business.id,
          name,
          (req.body.description || '').trim() || null,
          image_url,
          price,
          costPrice,
          categoryId,
          threshold,
          barcode,
          isSet,
          itemsPerSet,
          setCost,
          platformCategoryId,
        ]
      );
      productId = ins[0].id;
    } catch (err) {
      if (err.code === '23505') {
        const [categories, platformCategories] = await Promise.all([
          loadCategories(business.id),
          loadPlatformCategories(),
        ]);
        return res.render('products/form', {
          business,
          product: null,
          categories,
          platformCategories,
          error: 'That barcode is already used by another product.',
          values: req.body,
        });
      }
      throw err;
    }

    if (uploadedUrls.length > 0) {
      for (let i = 0; i < uploadedUrls.length; i++) {
        await db.query(
          'INSERT INTO product_images (business_id, product_id, url, sort_order) VALUES ($1,$2,$3,$4)',
          [business.id, productId, uploadedUrls[i], i]
        );
      }
    }

    if (initialStock > 0) {
      let note = 'Initial stock';
      if (isSet) {
        note = `${Math.floor(initialStock / itemsPerSet)} sets of ${itemsPerSet} @ ${setCost}`;
      }
      await recordMovement(db, {
        businessId: business.id,
        productId,
        type: 'initial',
        qtyChange: initialStock,
        unitCost: costPrice,
        note,
      });
    }

    res.redirect('/dashboard/products');
  } catch (err) {
    next(err);
  }
});

// Edit form
router.get('/:id/edit', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const { rows } = await db.query(
      'SELECT * FROM products WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    if (!rows[0]) return res.status(404).send('Product not found');

    const { rows: images } = await db.query(
      'SELECT * FROM product_images WHERE product_id = $1 ORDER BY sort_order',
      [rows[0].id]
    );
    const product = { ...rows[0], images };
    const [categories, platformCategories] = await Promise.all([
      loadCategories(business.id),
      loadPlatformCategories(),
    ]);
    res.render('products/form', {
      business,
      product,
      categories,
      platformCategories,
      error: null,
      values: product,
    });
  } catch (err) {
    next(err);
  }
});

// Update product (stock is managed via restocks and sales)
router.post('/:id', requireAuth, requireOwner, blockIfPaused, productUpload.array('images', 6), async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const { rows } = await db.query(
      'SELECT * FROM products WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    const existing = rows[0];
    if (!existing) return res.status(404).send('Product not found');

    const name = (req.body.name || '').trim();
    if (!name) {
      const { rows: images } = await db.query(
        'SELECT * FROM product_images WHERE product_id = $1 ORDER BY sort_order',
        [existing.id]
      );
      const [categories, platformCategories] = await Promise.all([
        loadCategories(business.id),
        loadPlatformCategories(),
      ]);
      return res.render('products/form', {
        business,
        product: { ...existing, images },
        categories,
        platformCategories,
        error: 'Product name is required.',
        values: req.body,
      });
    }

    const price = Number(req.body.price || 0);
    const rawThreshold = parseInt(req.body.low_stock_threshold || '5', 10);
    const threshold = Number.isNaN(rawThreshold) ? 5 : rawThreshold;

    const isSet = req.body.is_set === 'on' || req.body.is_set === 'true';
    let itemsPerSet = null;
    let setCost = null;
    let costPrice = Number(req.body.cost_price || 0);

    if (isSet) {
      itemsPerSet = parseInt(req.body.items_per_set || '0', 10) || 0;
      setCost = Number(req.body.set_cost || 0);
      if (itemsPerSet < 1) {
        const { rows: images } = await db.query(
          'SELECT * FROM product_images WHERE product_id = $1 ORDER BY sort_order',
          [existing.id]
        );
        const [categories, platformCategories] = await Promise.all([
          loadCategories(business.id),
          loadPlatformCategories(),
        ]);
        return res.render('products/form', {
          business,
          product: { ...existing, images },
          categories,
          platformCategories,
          error: 'Items per set must be at least 1.',
          values: req.body,
        });
      }
      costPrice = Number((setCost / itemsPerSet).toFixed(2));
    }

    const categoryId = req.body.category_id ? Number(req.body.category_id) : null;
    const platformCategoryId = req.body.platform_category_id ? Number(req.body.platform_category_id) : null;
    const barcode = (req.body.barcode || '').trim() || null;
    const image_url = existing.image_url;

    try {
      await db.query(
        `UPDATE products
         SET name=$1, description=$2, image_url=$3, price=$4, cost_price=$5,
             category_id=$6, low_stock_threshold=$7, barcode=$8,
             is_set=$9, items_per_set=$10, set_cost=$11, platform_category_id=$12
         WHERE id=$13 AND business_id=$14`,
        [
          name,
          (req.body.description || '').trim() || null,
          image_url,
          price,
          costPrice,
          categoryId,
          threshold,
          barcode,
          isSet,
          itemsPerSet,
          setCost,
          platformCategoryId,
          existing.id,
          business.id,
        ]
      );
    } catch (err) {
      if (err.code === '23505') {
        const { rows: images } = await db.query(
          'SELECT * FROM product_images WHERE product_id = $1 ORDER BY sort_order',
          [existing.id]
        );
        const [categories, platformCategories] = await Promise.all([
          loadCategories(business.id),
          loadPlatformCategories(),
        ]);
        return res.render('products/form', {
          business,
          product: { ...existing, images },
          categories,
          platformCategories,
          error: 'That barcode is already used by another product.',
          values: Object.assign({}, existing, req.body),
        });
      }
      throw err;
    }

    const files = req.files || [];
    if (files.length > 0) {
      const uploadedUrls = await storeUploadedImages(files, business.id);
      const existingCover = existing.image_url;
      const maxRow = await db.query(
        'SELECT COALESCE(MAX(sort_order),-1) AS m FROM product_images WHERE product_id = $1',
        [existing.id]
      );
      const sortStart = Number(maxRow.rows[0].m) + 1;

      for (let i = 0; i < uploadedUrls.length; i++) {
        await db.query(
          'INSERT INTO product_images (business_id, product_id, url, sort_order) VALUES ($1,$2,$3,$4)',
          [business.id, existing.id, uploadedUrls[i], sortStart + i]
        );
      }
      if (!existingCover) {
        await db.query(
          'UPDATE products SET image_url = $1 WHERE id = $2',
          [uploadedUrls[0], existing.id]
        );
      }
    }

    res.redirect('/dashboard/products');
  } catch (err) {
    next(err);
  }
});

// Delete a product image
router.post('/:id/images/:imageId/delete', requireAuth, requireOwner, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const { rows: pRows } = await db.query(
      'SELECT * FROM products WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    const product = pRows[0];
    if (!product) return res.status(404).send('Product not found');

    const { rows: iRows } = await db.query(
      'SELECT * FROM product_images WHERE id = $1 AND product_id = $2',
      [req.params.imageId, product.id]
    );
    const img = iRows[0];
    if (!img) return res.status(404).send('Image not found');

    await db.query('DELETE FROM product_images WHERE id = $1', [img.id]);

    if (product.image_url === img.url) {
      const { rows: nextRows } = await db.query(
        'SELECT url FROM product_images WHERE product_id = $1 ORDER BY sort_order LIMIT 1',
        [product.id]
      );
      await db.query(
        'UPDATE products SET image_url = $1 WHERE id = $2',
        [nextRows[0] ? nextRows[0].url : null, product.id]
      );
    }

    res.redirect('/dashboard/products/' + product.id + '/edit');
  } catch (err) {
    next(err);
  }
});

// Toggle active
router.post('/:id/toggle', requireAuth, requireOwner, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    await db.query(
      'UPDATE products SET is_active = NOT is_active WHERE id = $1 AND business_id = $2',
      [req.params.id, business.id]
    );
    res.redirect('/dashboard/products');
  } catch (err) {
    next(err);
  }
});

module.exports = router;