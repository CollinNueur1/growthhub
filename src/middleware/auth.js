function loadUser(req, res, next) {
  res.locals.currentUser = req.session.userId ? { id: req.session.userId } : null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.redirect('/login');
  next();
}

function requireGuest(req, res, next) {
  if (req.session.userId) return res.redirect('/dashboard');
  next();
}

module.exports = { loadUser, requireAuth, requireGuest };