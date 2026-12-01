function requireOwner(req, res, next) {
  if (!res.locals.isOwner) return res.status(404).send('Not found');
  next();
}

module.exports = { requireOwner };