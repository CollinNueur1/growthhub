const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { blockIfPaused } = require('../middleware/paused');
const { isPremium } = require('../plan');

const router = express.Router();

async function getBusiness(userId, resLocalsBusiness) {
  if (resLocalsBusiness) return resLocalsBusiness;
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  return rows[0];
}

async function loadExpenseCategories(businessId) {
  const { rows } = await db.query(
    'SELECT * FROM expense_categories WHERE business_id = $1 ORDER BY name',
    [businessId]
  );
  return rows;
}

// Summary + recent expenses
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [business.id];
    let where = 'business_id = $1';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      where += ` AND recorded_by_user_id = $${params.length}`;
    }

    const [allTime, thisMonth, recent] = await Promise.all([
      db.query(
        `SELECT COALESCE(SUM(amount),0) AS total, COUNT(*)::int AS n FROM expenses WHERE ${where}`,
        params
      ),
      db.query(
        `SELECT COALESCE(SUM(amount),0) AS total, COUNT(*)::int AS n
         FROM expenses
         WHERE ${where}
           AND spent_at >= date_trunc('month', now())
           AND spent_at <  date_trunc('month', now()) + interval '1 month'`,
        params
      ),
      db.query(
        `SELECT * FROM expenses WHERE ${where}
         ORDER BY spent_at DESC, id DESC LIMIT 15`,
        params
      ),
    ]);

    res.render('expenses/list', {
      business,
      totalAll: Number(allTime.rows[0].total),
      countAll: allTime.rows[0].n,
      totalMonth: Number(thisMonth.rows[0].total),
      countMonth: thisMonth.rows[0].n,
      recent: recent.rows,
      error: req.query.error || null,
      isPremium: (b) => isPremium(b),
      isSeller: res.locals.isSeller,
    });
  } catch (err) {
    next(err);
  }
});

// Full list (all expenses, paginated-lite: latest 300) — placed before /:id/edit
router.get('/all', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [business.id];
    let where = 'business_id = $1';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      where += ` AND recorded_by_user_id = $${params.length}`;
    }

    const { rows: expenses } = await db.query(
      `SELECT * FROM expenses WHERE ${where}
       ORDER BY spent_at DESC, id DESC LIMIT 300`,
      params
    );
    const total = expenses.reduce((s, e) => s + Number(e.amount), 0);
    res.render('expenses/all', {
      business,
      expenses,
      total,
      isPremium: (b) => isPremium(b),
      isSeller: res.locals.isSeller,
    });
  } catch (err) {
    next(err);
  }
});

// New expense form
router.get('/new', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');
    const categories = await loadExpenseCategories(business.id);
    res.render('expenses/form', { business, expense: null, categories, error: null, values: {} });
  } catch (err) {
    next(err);
  }
});

// Create expense
router.post('/', requireAuth, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const description = (req.body.description || '').trim();
    const notes = (req.body.notes || '').trim();
    const fullDescription = notes ? `${description} — ${notes}` : description;
    const amount = Number(req.body.amount);
    const category = (req.body.category || '').trim() || null;
    const spent_at = (req.body.spent_at || '').trim() || null;

    if (!description || !amount || amount <= 0) {
      const categories = await loadExpenseCategories(business.id);
      return res.render('expenses/form', {
        business, expense: null, categories,
        error: 'Description and a positive amount are required.',
        values: req.body,
      });
    }

    const recordedBy = res.locals.isSeller ? req.session.userId : null;
    await db.query(
      `INSERT INTO expenses (business_id, description, amount, category, spent_at, recorded_by_user_id)
       VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now()),$6)`,
      [business.id, fullDescription, amount, category, spent_at, recordedBy]
    );
    res.redirect('/dashboard/expenses');
  } catch (err) {
    next(err);
  }
});

// Edit form
router.get('/:id/edit', requireAuth, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [req.params.id, business.id];
    let sql = 'SELECT * FROM expenses WHERE id = $1 AND business_id = $2';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      sql += ` AND recorded_by_user_id = $${params.length}`;
    }

    const { rows } = await db.query(sql, params);
    const expense = rows[0];
    if (!expense) return res.status(404).send('Expense not found');

    const categories = await loadExpenseCategories(business.id);
    const values = {
      description: expense.description,
      amount: expense.amount,
      category: expense.category,
      spent_at: new Date(expense.spent_at).toISOString().slice(0, 10),
    };
    res.render('expenses/form', { business, expense, categories, error: null, values });
  } catch (err) {
    next(err);
  }
});

// Update expense
router.post('/:id', requireAuth, blockIfPaused, async (req, res, next) => {
  try {
    const business = await getBusiness(req.session.userId, res.locals.business);
    if (!business) return res.redirect('/dashboard/business/new');

    const params = [req.params.id, business.id];
    let sql = 'SELECT * FROM expenses WHERE id = $1 AND business_id = $2';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      sql += ` AND recorded_by_user_id = $${params.length}`;
    }

    const { rows } = await db.query(sql, params);
    const expense = rows[0];
    if (!expense) return res.status(404).send('Expense not found');

    const description = (req.body.description || '').trim();
    const notes = (req.body.notes || '').trim();
    const fullDescription = notes ? `${description} — ${notes}` : description;
    const amount = Number(req.body.amount);
    const category = (req.body.category || '').trim() || null;
    const spent_at = (req.body.spent_at || '').trim() || null;

    if (!description || !amount || amount <= 0) {
      const categories = await loadExpenseCategories(business.id);
      return res.render('expenses/form', {
        business, expense, categories,
        error: 'Description and a positive amount are required.',
        values: req.body,
      });
    }

    const updateParams = [fullDescription, amount, category, spent_at, expense.id, business.id];
    let updateSql = `UPDATE expenses SET description=$1, amount=$2, category=$3,
              spent_at = COALESCE($4::timestamptz, spent_at)
       WHERE id=$5 AND business_id=$6`;
    if (res.locals.isSeller) {
      updateParams.push(req.session.userId);
      updateSql += ` AND recorded_by_user_id = $${updateParams.length}`;
    }

    await db.query(updateSql, updateParams);
    res.redirect('/dashboard/expenses');
  } catch (err) {
    next(err);
  }
});

// Delete expense (premium only; system-generated expenses cannot be deleted)
router.post('/:id/delete', requireAuth, blockIfPaused, async (req, res, next) => {
  try {
    if (!isPremium(res.locals.business)) {
      return res.redirect('/dashboard/billing?blocked=delete');
    }
    const business = res.locals.business;

    const params = [req.params.id, business.id];
    let sql = 'SELECT * FROM expenses WHERE id = $1 AND business_id = $2';
    if (res.locals.isSeller) {
      params.push(req.session.userId);
      sql += ` AND recorded_by_user_id = $${params.length}`;
    }
    const { rows } = await db.query(sql, params);
    const exp = rows[0];
    if (!exp) return res.status(404).send('Expense not found');
    if (exp.is_system_generated) {
      return res.redirect('/dashboard/expenses?error=' + encodeURIComponent(
        'System-generated expenses (GrowthHub subscription) cannot be deleted.'
      ));
    }

    await db.query('DELETE FROM expenses WHERE id = $1 AND business_id = $2', [
      req.params.id,
      business.id,
    ]);
    res.redirect('/dashboard/expenses');
  } catch (err) {
    next(err);
  }
});

module.exports = router;