const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { requireOwner } = require('../middleware/owner');
const { getActiveBusiness, limitsFor } = require('../plan');

const router = express.Router();

function describeBlocked(reason) {
  switch (reason) {
    case 'inventory':      return 'Inventory management is a premium feature.';
    case 'premiumReports': return 'Advanced reports are a premium feature.';
    case 'csvExport':      return 'CSV export is a premium feature.';
    case 'products':       return 'You have reached the free plan product limit.';
    case 'sellers':        return 'Seller accounts are a premium feature.';
    case 'delete':         return 'Deleting sales and expenses is a premium feature.';
    default:               return 'That feature requires an upgraded plan.';
  }
}

router.get('/', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const business = res.locals.business || await getActiveBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const planLimits = res.locals.planLimits || limitsFor(business.plan);

    const productCount = await db.query(
      'SELECT COUNT(*)::int AS n FROM products WHERE business_id = $1',
      [business.id]
    );

    const blocked = req.query.blocked
      ? describeBlocked(req.query.blocked)
      : null;

    res.render('billing/index', {
      business,
      planLimits,
      productCount: productCount.rows[0].n,
      blocked,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;