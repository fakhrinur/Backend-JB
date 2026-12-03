const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const dotenv = require('dotenv');
const { rateLimit } = require('express-rate-limit');

dotenv.config();

const { assertConfig, getAllowedOrigins } = require('./lib/config');
assertConfig();

// BigInt JSON serialization (Prisma BigInt -> number for rupiah values)
BigInt.prototype.toJSON = function () {
  return Number(this);
};

const app = express();
const PORT = process.env.PORT || 5000;

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

const allowedOrigins = new Set(getAllowedOrigins());
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true); // server-to-server / webhook
      const clean = origin.replace(/\/+$/, '');
      if (allowedOrigins.has(clean)) return cb(null, true);
      return cb(Object.assign(new Error('Origin tidak diizinkan'), { status: 403 }));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600
  })
);

app.use(express.json({ limit: '100kb' }));

const jsonLimitMessage = { error: 'Terlalu banyak permintaan. Coba lagi nanti.' };

const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: jsonLimitMessage,
  skip: (req) => req.path.startsWith('/webhook')
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Terlalu banyak percobaan login. Coba lagi 15 menit lagi.' }
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak pendaftaran dari jaringan ini. Coba lagi nanti.' }
});

const forgotLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan reset password. Coba lagi nanti.' }
});

const orderLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak pesanan dari jaringan ini. Coba lagi nanti.' }
});

const lookupLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak pengecekan status. Coba lagi nanti.' }
});

const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Rate limit webhook' }
});

app.use('/api', generalLimiter);
app.post('/api/auth/login', authLimiter);
app.post('/api/auth/register', registerLimiter);
app.post('/api/auth/forgot-password', forgotLimiter);
app.post('/api/auth/reset-password', forgotLimiter);
app.post('/api/orders', orderLimiter);
app.get('/api/orders/:id', lookupLimiter);
app.use('/api/webhook', webhookLimiter);

const authRoutes = require('./routes/auth');
const catalogRoutes = require('./routes/catalog');
const { router: orderRoutes } = require('./routes/orders');
const walletRoutes = require('./routes/wallet');
const adminRoutes = require('./routes/admin');
const reviewRoutes = require('./routes/reviews');

app.use('/api/auth', authRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', reviewRoutes);
app.use('/api', orderRoutes);
app.use('/api', catalogRoutes);

app.get('/', (req, res) => {
  res.json({ message: 'Roblox Digital Store API - Elfesera' });
});

app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint tidak ditemukan' });
});

app.use((err, req, res, next) => {
  if (err.status === 403 && err.message === 'Origin tidak diizinkan') {
    return res.status(403).json({ error: err.message });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Body request terlalu besar' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON tidak valid' });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`Backend server running on port ${PORT}`);
});
