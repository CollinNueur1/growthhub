const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

async function getBusiness(userId) {
  const { rows } = await db.query(
    'SELECT * FROM businesses WHERE owner_user_id = $1 ORDER BY id LIMIT 1',
    [userId]
  );
  return rows[0];
}

function parseRange(q) {
  const now = new Date();
  const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const from = q.from ? new Date(q.from + 'T00:00:00') : firstOfMonth;
  const to = q.to ? new Date(q.to + 'T23:59:59') : now;
  return { from, to };
}

async function loadReport(businessId, from, to) {
  const params = [businessId, from.toISOString(), to.toISOString()];

  const [
    sales,
    payments,
    paymentsByMethod,
    expenses,
    expensesByCategory,
    outstanding,
    topProducts,
    categoryPerf,
    categoryStock,
    stockPurchases,
  ] = await Promise.all([
    // Total sales (sum of total_amount) and count
    db.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(total_amount),0) AS total
       FROM sales WHERE business_id = $1 AND created_at BETWEEN $2 AND $3`,
      params
    ),
    // Total payments received (any sale) in period
    db.query(
      `SELECT COALESCE(SUM(amount),0) AS total
       FROM payments WHERE business_id = $1 AND paid_at BETWEEN $2 AND $3`,
      params
    ),
    // Payments split by method
    db.query(
      `SELECT COALESCE(method,'other') AS method, COALESCE(SUM(amount),0) AS total
       FROM payments WHERE business_id = $1 AND paid_at BETWEEN $2 AND $3
       GROUP BY COALESCE(method,'other') ORDER BY total DESC`,
      params
    ),
    // Expenses total in period
    db.query(
      `SELECT COALESCE(SUM(amount),0) AS total, COUNT(*)::int AS n
       FROM expenses WHERE business_id = $1 AND spent_at BETWEEN $2 AND $3`,
      params
    ),
    // Expenses breakdown by category
    db.query(
      `SELECT COALESCE(category,'Uncategorized') AS category, COALESCE(SUM(amount),0) AS total, COUNT(*)::int AS n
       FROM expenses WHERE business_id = $1 AND spent_at BETWEEN $2 AND $3
       GROUP BY COALESCE(category,'Uncategorized') ORDER BY total DESC`,
      params
    ),
    // Outstanding debts (all-time, not just period)
    db.query(
      `SELECT COALESCE(SUM(s.total_amount - COALESCE(paid,0)),0) AS total,
              COUNT(*)::int AS n
       FROM sales s
       LEFT JOIN (SELECT sale_id, SUM(amount) AS paid FROM payments GROUP BY sale_id) p
         ON p.sale_id = s.id
       WHERE s.business_id = $1
         AND s.total_amount - COALESCE(paid,0) > 0.001`,
      [businessId]
    ),
    // Top products sold in period (by quantity and revenue + profit)
    db.query(
      `SELECT si.product_name_snapshot AS name,
              SUM(si.quantity)::int AS qty,
              SUM(si.line_total) AS revenue,
              SUM((si.unit_price_snapshot - si.unit_cost_snapshot) * si.quantity) AS profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.business_id = $1 AND s.created_at BETWEEN $2 AND $3
       GROUP BY si.product_name_snapshot
       ORDER BY revenue DESC LIMIT 20`,
      params
    ),
    // Category performance (sold in period)
    db.query(
      `SELECT COALESCE(c.name,'Uncategorized') AS category,
              SUM(si.quantity)::int AS qty,
              SUM(si.line_total) AS revenue,
              SUM((si.unit_price_snapshot - si.unit_cost_snapshot) * si.quantity) AS profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE s.business_id = $1 AND s.created_at BETWEEN $2 AND $3
       GROUP BY COALESCE(c.name,'Uncategorized')
       ORDER BY revenue DESC`,
      params
    ),
    // Category stock summary (current)
    db.query(
      `SELECT COALESCE(c.name,'Uncategorized') AS category,
              COUNT(p.id)::int AS products,
              COALESCE(SUM(p.stock_qty),0)::int AS stock_left
       FROM products p
       LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE p.business_id = $1 AND p.is_active = TRUE
       GROUP BY COALESCE(c.name,'Uncategorized')
       ORDER BY category`,
      [businessId]
    ),
    // Stock purchases (restocks + initial) in period
    db.query(
      `SELECT sm.id, sm.created_at, sm.type, sm.qty_change, sm.unit_cost, sm.note,
              p.name AS product_name
       FROM stock_movements sm
       JOIN products p ON p.id = sm.product_id
       WHERE sm.business_id = $1
         AND sm.type IN ('initial','restock')
         AND sm.created_at BETWEEN $2 AND $3
       ORDER BY sm.created_at DESC LIMIT 200`,
      params
    ),
  ]);

  const salesTotal = Number(sales.rows[0].total);
  const salesCount = sales.rows[0].n;
  const paymentsTotal = Number(payments.rows[0].total);
  const expensesTotal = Number(expenses.rows[0].total);
  const expensesCount = expenses.rows[0].n;
  const outstandingTotal = Number(outstanding.rows[0].total);
  const outstandingCount = outstanding.rows[0].n;

  // Revenue = sales total. Profit = sum of per-line profit (from snapshots).
  const profit = topProducts.rows.reduce((s, r) => s + Number(r.profit), 0);
  // Cash available = payments received in period − expenses in period
  const cashAvailable = paymentsTotal - expensesTotal;
  // Net profit approximation = profit − expenses in period
  const netProfit = profit - expensesTotal;

  return {
    salesTotal, salesCount,
    paymentsTotal,
    expensesTotal, expensesCount,
    outstandingTotal, outstandingCount,
    profit, cashAvailable, netProfit,
    paymentsByMethod: paymentsByMethod.rows,
    expensesByCategory: expensesByCategory.rows,
    topProducts: topProducts.rows,
    categoryPerf: categoryPerf.rows,
    categoryStock: categoryStock.rows,
    stockPurchases: stockPurchases.rows,
  };
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    if (res.locals.isSeller) return res.redirect('/dashboard');

    const business = res.locals.business || await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const premium = Boolean(res.locals.planLimits && res.locals.planLimits.premiumReports);
    const { from, to } = parseRange(req.query);
    const data = await loadReport(business.id, from, to);

    res.render('reports/index', {
      business,
      premium,
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      ...data,
    });
  } catch (err) {
    next(err);
  }
});

// CSV export of key tables for the selected range
router.get('/export.csv', requireAuth, async (req, res, next) => {
  try {
    if (res.locals.isSeller) return res.redirect('/dashboard');

    if (!res.locals.planLimits || !res.locals.planLimits.csvExport) {
      return res.redirect('/dashboard/billing?blocked=csvExport');
    }

    const business = res.locals.business || await getBusiness(req.session.userId);
    if (!business) return res.redirect('/dashboard/business/new');

    const { from, to } = parseRange(req.query);
    const d = await loadReport(business.id, from, to);

    const lines = [];
    const push = (s) => lines.push(s);
    const esc = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const row = (arr) => push(arr.map(esc).join(','));

    push(`GrowthHub report — ${business.name}`);
    row(['From', from.toISOString().slice(0, 10)]);
    row(['To', to.toISOString().slice(0, 10)]);
    push('');

    push('Performance overview');
    row(['Metric', 'Value']);
    row(['Sales total', d.salesTotal]);
    row(['Sales count', d.salesCount]);
    row(['Payments received', d.paymentsTotal]);
    row(['Expenses', d.expensesTotal]);
    row(['Profit', d.profit]);
    row(['Cash available (payments − expenses)', d.cashAvailable]);
    row(['Outstanding debts (all time)', d.outstandingTotal]);
    row(['Net profit (profit − expenses)', d.netProfit]);
    push('');

    push('Payments by method');
    row(['Method', 'Total']);
    d.paymentsByMethod.forEach(r => row([r.method, r.total]));
    push('');

    push('Expenses by category');
    row(['Category', 'Total', 'Count']);
    d.expensesByCategory.forEach(r => row([r.category, r.total, r.n]));
    push('');

    push('Category performance');
    row(['Category', 'Qty sold', 'Revenue', 'Profit']);
    d.categoryPerf.forEach(r => row([r.category, r.qty, r.revenue, r.profit]));
    push('');

    push('Category stock summary');
    row(['Category', 'Products', 'Stock left']);
    d.categoryStock.forEach(r => row([r.category, r.products, r.stock_left]));
    push('');

    push('Top products');
    row(['Product', 'Qty', 'Revenue', 'Profit']);
    d.topProducts.forEach(r => row([r.name, r.qty, r.revenue, r.profit]));
    push('');

    push('Stock purchases');
    row(['Date', 'Product', 'Type', 'Qty', 'Unit cost', 'Note']);
    d.stockPurchases.forEach(r => row([
      new Date(r.created_at).toISOString(),
      r.product_name, r.type, r.qty_change, r.unit_cost, r.note,
    ]));

    const csv = lines.join('\n');
    const filename = `growthhub-report-${from.toISOString().slice(0,10)}_to_${to.toISOString().slice(0,10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

module.exports = router;