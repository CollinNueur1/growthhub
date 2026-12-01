const { limitsFor } = require('../plan');

function attachPlan(req, res, next) {
  // Populated by /dashboard when business is loaded; here we just expose limits if present
  if (res.locals.business) {
    res.locals.planLimits = limitsFor(res.locals.business.plan);
  }
  next();
}

function requirePlanFeature(feature) {
  return (req, res, next) => {
    const biz = res.locals.business;
    const limits = limitsFor(biz ? biz.plan : 'free');
    if (!limits[feature]) {
      return res.redirect('/dashboard/billing?blocked=' + encodeURIComponent(feature));
    }
    next();
  };
}

module.exports = { attachPlan, requirePlanFeature };