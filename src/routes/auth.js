const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../lib/prisma');
const { authenticateToken } = require('../middleware/auth');
const { shapeWallet } = require('../lib/shape');
const { getJwtSecret } = require('../lib/config');
const { randomToken, sha256 } = require('../lib/ids');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../lib/notify');

const router = express.Router();

const PASSWORD_MIN = 8;
const RESET_TOKEN_MINUTES = 60;
const VERIFY_TOKEN_HOURS = 24;

const normalizeEmail = (v) => String(v || '').trim().toLowerCase();
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254;

const signToken = (user) =>
  jwt.sign({ id: user.id, email: user.email, role: user.role }, getJwtSecret(), {
    expiresIn: '7d',
    algorithm: 'HS256'
  });

const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  phone: u.phone,
  role: u.role,
  isActive: u.isActive,
  emailVerified: Boolean(u.emailVerifiedAt),
  createdAt: u.createdAt,
  wallet: u.wallet ? shapeWallet(u.wallet) : null
});

const issueEmailVerification = async (user) => {
  const token = randomToken();
  await prisma.userToken.create({
    data: {
      userId: user.id,
      type: 'EMAIL_VERIFICATION',
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + VERIFY_TOKEN_HOURS * 60 * 60 * 1000)
    }
  });
  return sendVerificationEmail(user, token);
};

// FR-001
router.post('/register', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const phone = req.body.phone ? String(req.body.phone).trim() : null;

    if (!name || !email || !password) return res.status(400).json({ error: 'Nama, email, dan password wajib diisi' });
    if (name.length > 80) return res.status(400).json({ error: 'Nama maksimal 80 karakter' });
    if (!isEmail(email)) return res.status(400).json({ error: 'Format email tidak valid' });
    if (password.length < PASSWORD_MIN) return res.status(400).json({ error: `Password minimal ${PASSWORD_MIN} karakter` });

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(400).json({ error: 'Email sudah terdaftar' });

    const hashed = await bcrypt.hash(password, 12);
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: { name, email, password: hashed, phone, wallet: { create: { balance: 0n } } },
        include: { wallet: true }
      });
      await tx.auditLog.create({
        data: { userId: created.id, action: 'REGISTER', entity: 'User', entityId: created.id, ipAddress: req.ip }
      });
      return created;
    });

    const verificationSent = await issueEmailVerification(user).catch(() => false);

    res.status(201).json({
      token: signToken(user),
      user: publicUser(user),
      emailVerificationSent: Boolean(verificationSent)
    });
  } catch (err) {
    console.error('[auth] register gagal:', err);
    res.status(500).json({ error: 'Gagal mendaftar' });
  }
});

// FR-002
router.post('/login', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    if (!email || !password) return res.status(400).json({ error: 'Email dan password wajib diisi' });

    const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
    if (!user) return res.status(400).json({ error: 'Email atau password salah' });
    if (!user.isActive) return res.status(403).json({ error: 'Akun dinonaktifkan. Hubungi administrator.' });

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(400).json({ error: 'Email atau password salah' });

    res.json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    console.error('[auth] login gagal:', err);
    res.status(500).json({ error: 'Gagal login' });
  }
});

// FR-005
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { wallet: true } });
    if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });
    res.json({ user: publicUser(user) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/profile', authenticateToken, async (req, res) => {
  try {
    const { name, phone, oldPassword, newPassword } = req.body;
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { wallet: true } });
    if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

    const data = {};
    if (name !== undefined) {
      const clean = String(name).trim();
      if (!clean || clean.length > 80) return res.status(400).json({ error: 'Nama wajib diisi (maks 80 karakter)' });
      data.name = clean;
    }
    if (phone !== undefined) data.phone = phone ? String(phone).trim() : null;

    if (newPassword) {
      if (!oldPassword) return res.status(400).json({ error: 'Password lama wajib diisi' });
      const valid = await bcrypt.compare(String(oldPassword), user.password);
      if (!valid) return res.status(400).json({ error: 'Password lama salah' });
      if (String(newPassword).length < PASSWORD_MIN) {
        return res.status(400).json({ error: `Password baru minimal ${PASSWORD_MIN} karakter` });
      }
      data.password = await bcrypt.hash(String(newPassword), 12);
    }

    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.user.update({ where: { id: user.id }, data, include: { wallet: true } });
      await tx.auditLog.create({
        data: { userId: user.id, action: 'PROFILE_UPDATE', entity: 'User', entityId: user.id, ipAddress: req.ip }
      });
      return u;
    });

    res.json({ user: publicUser(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Kirim link verifikasi ulang
router.post('/verify-email/request', authenticateToken, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });
    if (user.emailVerifiedAt) return res.json({ message: 'Email sudah terverifikasi' });
    const sent = await issueEmailVerification(user).catch(() => false);
    res.json({ message: sent ? 'Email verifikasi dikirim' : 'Email belum dikonfigurasi, hubungi admin' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/verify-email', async (req, res) => {
  try {
    const token = String(req.body.token || req.query.token || '');
    if (!token) return res.status(400).json({ error: 'Token wajib diisi' });

    const row = await prisma.userToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.type !== 'EMAIL_VERIFICATION' || row.usedAt || row.expiresAt < new Date()) {
      return res.status(400).json({ error: 'Token verifikasi tidak valid atau kedaluwarsa' });
    }

    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date() } });
      await tx.userToken.update({ where: { id: row.id }, data: { usedAt: new Date() } });
      await tx.auditLog.create({
        data: { userId: row.userId, action: 'EMAIL_VERIFIED', entity: 'User', entityId: row.userId, ipAddress: req.ip }
      });
    });

    res.json({ message: 'Email berhasil diverifikasi' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Selalu balas generik supaya tidak bisa dipakai menebak email terdaftar.
router.post('/forgot-password', async (req, res) => {
  const generic = { message: 'Kalau email terdaftar, link reset password sudah dikirim' };
  try {
    const email = normalizeEmail(req.body.email);
    if (!email || !isEmail(email)) return res.json(generic);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.isActive) return res.json(generic);

    const token = randomToken();
    await prisma.$transaction(async (tx) => {
      await tx.userToken.updateMany({
        where: { userId: user.id, type: 'PASSWORD_RESET', usedAt: null },
        data: { usedAt: new Date() }
      });
      await tx.userToken.create({
        data: {
          userId: user.id,
          type: 'PASSWORD_RESET',
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60 * 1000)
        }
      });
      await tx.auditLog.create({
        data: { userId: user.id, action: 'PASSWORD_RESET_REQUEST', entity: 'User', entityId: user.id, ipAddress: req.ip }
      });
    });

    const sent = await sendPasswordResetEmail(user, token);
    if (!sent) console.warn('[auth] reset password diminta tapi email belum dikonfigurasi');
    return res.json(generic);
  } catch (err) {
    console.error('[auth] forgot-password gagal:', err);
    return res.json(generic);
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const token = String(req.body.token || '');
    const password = String(req.body.password || '');
    if (!token) return res.status(400).json({ error: 'Token wajib diisi' });
    if (password.length < PASSWORD_MIN) return res.status(400).json({ error: `Password minimal ${PASSWORD_MIN} karakter` });

    const row = await prisma.userToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.type !== 'PASSWORD_RESET' || row.usedAt || row.expiresAt < new Date()) {
      return res.status(400).json({ error: 'Token reset tidak valid atau kedaluwarsa' });
    }

    const hashed = await bcrypt.hash(password, 12);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: row.userId }, data: { password: hashed } });
      await tx.userToken.update({ where: { id: row.id }, data: { usedAt: new Date() } });
      await tx.auditLog.create({
        data: { userId: row.userId, action: 'PASSWORD_RESET', entity: 'User', entityId: row.userId, ipAddress: req.ip }
      });
    });

    res.json({ message: 'Password berhasil diubah. Silakan login.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
