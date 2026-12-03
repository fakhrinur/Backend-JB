const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../lib/config');

const getToken = (req) => {
  const authHeader = req.headers['authorization'];
  return authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
};

const verify = (token) => jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });

const authenticateToken = (req, res, next) => {
  const token = getToken(req);
  if (!token) return res.status(401).json({ error: 'Access token required' });

  try {
    req.user = verify(token);
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

const optionalAuth = (req, res, next) => {
  const token = getToken(req);
  if (!token) return next();

  try {
    req.user = verify(token);
  } catch (err) {
    // Token invalid di endpoint opsional: lanjut sebagai tamu.
  }
  return next();
};

const requireAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Admin resource, access denied' });
  }
  next();
};

module.exports = { authenticateToken, optionalAuth, requireAdmin };
