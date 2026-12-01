const db = require('../db');
const { getActiveBusiness, limitsFor } = require('../plan');

async function loadBusiness(req, res, next) {
  if (!req.session.userId) return next();
  try {
    // First, find the user to know their role and business association
    const { rows: userRows } = await db.query(
      'SELECT id, role, business_id FROM users WHERE id = $1',
      [req.session.userId]
    );
    const user = userRows[0];
    res.locals.currentRole = user ? user.role : null;

    let business = null;

    if (user && user.role === 'seller') {
      // Seller: business comes from their user row
      if (user.business_id) {
        const { rows: bizRows } = await db.query(
          'SELECT * FROM businesses WHERE id = $1',
          [user.business_id]
        );
        business = bizRows[0] || null;
        if (business) business = await getActiveBusiness(business.owner_user_id);
      }
    } else if (user && user.role === 'business') {
      business = await getActiveBusiness(user.id);
    }
    // admin: business is null; they use /admin

    res.locals.business = business;
    res.locals.planLimits = limitsFor(business ? business.plan : 'free');
    res.locals.paused = !!(business && business.subscription_status === 'cancelled');
    res.locals.isSeller = !!(user && user.role === 'seller');
    res.locals.isOwner = !!(user && user.role === 'business');
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { loadBusiness };