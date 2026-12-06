const express = require('express');
const db = require('../db');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const q = (req.query.q || '').trim();
    const params = [];
    let where = "b.subscription_status <> 'cancelled'";
    if (q) {
      params.push(`%${q}%`);
      where += ` AND b.name ILIKE $${params.length}`;
    }
    const { rows: shops } = await db.query(
      `SELECT b.*,
              (SELECT COUNT(*)::int FROM products p
               WHERE p.business_id = b.id AND p.is_active = TRUE) AS product_count
       FROM businesses b
       WHERE ${where}
       ORDER BY b.name`,
      params
    );
    res.render('shops/index', { shops, q });
  } catch (err) {
    next(err);
  }
});

module.exports = router;