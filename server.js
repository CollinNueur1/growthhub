require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const db = require('./src/db');
const routes = require('./src/routes/index');
const authRoutes = require('./src/routes/auth');
const adminRoutes = require('./src/routes/admin');
const dashboardRoutes = require('./src/routes/dashboard');
const { loadUser } = require('./src/middleware/auth');
const { loadBusiness } = require('./src/middleware/business');
const productRoutes = require('./src/routes/products');
const saleRoutes = require('./src/routes/sales');
const paymentRoutes = require('./src/routes/payments');
const expenseRoutes = require('./src/routes/expenses');
const reportRoutes = require('./src/routes/reports');
const categoryRoutes = require('./src/routes/categories');
const inventoryRoutes = require('./src/routes/inventory');
const billingRoutes = require('./src/routes/billing');
const feedbackRoutes = require('./src/routes/feedback');
const sellerRoutes = require('./src/routes/sellers');
const orderRoutes = require('./src/routes/orders');
const marketplaceRoutes = require('./src/routes/marketplace');
const shopRoutes = require('./src/routes/shops');

const app = express();

// Render terminates TLS at the proxy, so trust the first proxy hop for secure cookies
app.set('trust proxy', 1);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(
  session({
    store: new PgSession({ pool: db }),
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 7 * 24 * 60 * 60 * 1000,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      httpOnly: true,
    },
  })
);

app.use(loadUser);
app.use(loadBusiness);

app.use('/', routes);
app.use('/', authRoutes);
app.use('/marketplace', marketplaceRoutes);
app.use('/shops', shopRoutes);
app.use('/admin', adminRoutes);
app.use('/dashboard/products', productRoutes);
app.use('/dashboard/sales', saleRoutes);
app.use('/dashboard/payments', paymentRoutes);
app.use('/dashboard/expenses', expenseRoutes);
app.use('/dashboard/reports', reportRoutes);
app.use('/dashboard/categories', categoryRoutes);
app.use('/dashboard/inventory', inventoryRoutes);
app.use('/dashboard/billing', billingRoutes);
app.use('/dashboard/feedback', feedbackRoutes);
app.use('/dashboard/sellers', sellerRoutes);
app.use('/dashboard/orders', orderRoutes);
app.use('/dashboard', dashboardRoutes);

// 404
app.use((req, res) => res.status(404).send('Not found'));

// error handler
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Server error');
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`GrowthHub running on http://localhost:${port}`));