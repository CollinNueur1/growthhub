const db = require('./db');

const PLAN_LIMITS = {
  free:    { products: 20,     inventory: false, premiumReports: false, csvExport: false, sellers: false },
  trial:   { products: Infinity, inventory: true, premiumReports: true,  csvExport: true,  sellers: true  },
  premium: { products: Infinity, inventory: true, premiumReports: true,  csvExport: true,  sellers: true  },
};

function limitsFor(plan) {
  return PLAN_LIMITS[plan] || PLAN_LIMITS.free;
}

/**
 * Ensure the business row is up to date: expire overdue trial or premium plans.
 * Returns the (possibly updated) business row.
 */
async function ensureFreshPlan(business) {
  if (!business) return business;

  // Trial expired -> drop to free
  if (business.plan === 'trial' && business.trial_ends_at && new Date(business.trial_ends_at) < new Date()) {
    const { rows } = await db.query(
      `UPDATE businesses
       SET plan = 'free', subscription_status = 'expired'
       WHERE id = $1
       RETURNING *`,
      [business.id]
    );
    return rows[0];
  }

  // Premium expired -> drop to free
  if (business.plan === 'premium' && business.subscription_ends_at && new Date(business.subscription_ends_at) < new Date()) {
    const { rows } = await db.query(
      `UPDATE businesses
       SET plan = 'free', subscription_status = 'expired'
       WHERE id = $1
       RETURNING *`,
      [business.id]
    );
    return rows[0];
  }

  return business;
}

async function getActiveBusiness(userId) {
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  if (!rows[0]) return null;
  return ensureFreshPlan(rows[0]);
}

function isPremium(business) {
  return !!(business && business.plan === 'premium' && business.subscription_status === 'active');
}

module.exports = { PLAN_LIMITS, limitsFor, ensureFreshPlan, getActiveBusiness, isPremium };