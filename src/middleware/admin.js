const db = require('../db');

async function requireAdmin(req, res, next) {
  if (!req.session.userId) return res.status(404).send('Not found');
  try {
    const { rows } = await db.query('SELECT role FROM users WHERE id = $1', [req.session.userId]);
    if (!rows[0] || rows[0].role !== 'admin') return res.status(404).send('Not found');
    res.locals.isAdmin = true;
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { requireAdmin };