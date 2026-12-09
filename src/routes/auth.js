const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireGuest } = require('../middleware/auth');

const router = express.Router();

router.get('/register', requireGuest, (req, res) => {
  res.render('auth/register', { error: null });
});

router.post('/register', requireGuest, async (req, res, next) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';

    if (!email || !password) {
      return res.render('auth/register', { error: 'Email and password are required.' });
    }
    if (password.length < 6) {
      return res.render('auth/register', { error: 'Password must be at least 6 characters.' });
    }

    const existing = await db.query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (existing.rowCount > 0) {
      return res.render('auth/register', { error: 'That email is already registered.' });
    }

    const hash = await bcrypt.hash(password, 10);
    const { rows } = await db.query(
      `INSERT INTO users (email, password_hash, role)
       VALUES ($1, $2, 'business')
       RETURNING id`,
      [email, hash]
    );

    req.session.userId = rows[0].id;
    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

router.get('/login', requireGuest, (req, res) => {
  res.render('auth/login', { error: null });
});

router.post('/login', requireGuest, async (req, res, next) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';

    const { rows } = await db.query(
      'SELECT id, password_hash, role FROM users WHERE email = $1',
      [email]
    );
    const user = rows[0];
    if (!user) {
      return res.render('auth/login', { error: 'Invalid email or password.' });
    }

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      return res.render('auth/login', { error: 'Invalid email or password.' });
    }

    req.session.userId = user.id;
    if (user.role === 'admin') return res.redirect('/admin');
    res.redirect('/dashboard');
  } catch (err) {
    next(err);
  }
});

// Show "forgot password" form
router.get('/forgot', requireGuest, (req, res) => {
  res.render('auth/forgot', { error: null, notice: null });
});

// Submit forgot-password request
router.post('/forgot', requireGuest, async (req, res, next) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    if (!email) {
      return res.render('auth/forgot', { error: 'Enter your email.', notice: null });
    }
    const { rows } = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (rows[0]) {
      const token = crypto.randomBytes(32).toString('hex');
      await db.query(
        `INSERT INTO password_resets (user_id, token, expires_at)
         VALUES ($1, $2, now() + interval '24 hours')`,
        [rows[0].id, token]
      );
    }
    // Always show the same message to avoid revealing which emails exist
    res.render('auth/forgot', {
      error: null,
      notice: 'If an account exists for that email, a reset link will be sent to you shortly. Contact support on WhatsApp if you need help.',
    });
  } catch (err) {
    next(err);
  }
});

// Show reset form (token from URL)
router.get('/reset/:token', requireGuest, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM password_resets
       WHERE token = $1 AND used_at IS NULL AND expires_at > now()`,
      [req.params.token]
    );
    if (!rows[0]) {
      return res.render('auth/forgot', {
        error: 'That reset link is invalid or has expired. Request a new one.',
        notice: null,
      });
    }
    res.render('auth/reset', { token: req.params.token, error: null });
  } catch (err) {
    next(err);
  }
});

// Submit new password
router.post('/reset/:token', requireGuest, async (req, res, next) => {
  try {
    const password = req.body.password || '';
    if (password.length < 6) {
      return res.render('auth/reset', { token: req.params.token, error: 'Password must be at least 6 characters.' });
    }
    const { rows } = await db.query(
      `SELECT * FROM password_resets
       WHERE token = $1 AND used_at IS NULL AND expires_at > now()`,
      [req.params.token]
    );
    if (!rows[0]) {
      return res.render('auth/forgot', {
        error: 'That reset link is invalid or has expired. Request a new one.',
        notice: null,
      });
    }
    const hash = await bcrypt.hash(password, 10);
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, rows[0].user_id]);
    await db.query('UPDATE password_resets SET used_at = now() WHERE id = $1', [rows[0].id]);
    res.redirect('/login?reset=1');
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

module.exports = router;