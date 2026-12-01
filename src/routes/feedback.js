const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.post('/', requireAuth, async (req, res, next) => {
  try {
    const message = (req.body.message || '').trim();
    if (!message) {
      return res.redirect((req.headers.referer || '/dashboard') + '?feedback=empty');
    }
    const biz = res.locals.business;
    await db.query(
      'INSERT INTO feedback (business_id, user_id, message) VALUES ($1,$2,$3)',
      [biz ? biz.id : null, req.session.userId, message]
    );
    const back = (req.headers.referer || '/dashboard').split('?')[0];
    res.redirect(back + '?feedback=thanks');
  } catch (err) {
    next(err);
  }
});

module.exports = router;