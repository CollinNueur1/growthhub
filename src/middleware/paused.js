function blockIfPaused(req, res, next) {
  if (res.locals.paused) {
    return res.redirect('/dashboard/paused');
  }
  next();
}

module.exports = { blockIfPaused };