const express = require('express');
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
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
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

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

module.exports = router;