const express = require('express');
const prisma = require('../lib/prisma');
const { authenticateToken } = require('../middleware/auth');
const { shapeWallet, shapeWalletTx, shapeTopup, n } = require('../lib/shape');
const { topupReference } = require('../lib/ids');
const { buildSnapParams, createSnap } = require('../lib/payments');

const router = express.Router();

// FR-028
router.get('/', authenticateToken, async (req, res) => {
  try {
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    if (!wallet) return res.status(404).json({ error: 'Wallet tidak ditemukan' });
    res.json(shapeWallet(wallet));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-029
router.get('/transactions', authenticateToken, async (req, res) => {
  try {
    const wallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    if (!wallet) return res.status(404).json({ error: 'Wallet tidak ditemukan' });
    const transactions = await prisma.walletTransaction.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    res.json(transactions.map(shapeWalletTx));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-030
router.post('/topup', authenticateToken, async (req, res) => {
  try {
    const amount = Number(req.body.amount);
    if (!Number.isInteger(amount) || amount < 10000) {
      return res.status(400).json({ error: 'Nominal top up minimal Rp10.000' });
    }
    if (amount > 10000000) {
      return res.status(400).json({ error: 'Nominal top up maksimal Rp10.000.000' });
    }

    const wallet = await prisma.wallet.findUnique({ where: { userId: req.user.id } });
    if (!wallet) return res.status(404).json({ error: 'Wallet tidak ditemukan' });

    const reference = topupReference();
    const topup = await prisma.$transaction(async (tx) => {
      const created = await tx.topup.create({
        data: {
          userId: req.user.id,
          walletId: wallet.id,
          reference,
          idempotencyKey: reference,
          provider: 'MIDTRANS',
          amount: BigInt(amount),
          status: 'PENDING'
        }
      });
      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'WALLET_TOPUP_REQUEST',
          entity: 'Topup',
          entityId: created.id,
          after: { reference, amount },
          ipAddress: req.ip
        }
      });
      return created;
    });

    let snap;
    try {
      snap = await createSnap(
        buildSnapParams({
          reference,
          amount,
          itemName: 'Top Up Saldo Wallet',
          customer: { first_name: req.user.email }
        })
      );
    } catch (err) {
      await prisma.topup.update({ where: { id: topup.id }, data: { status: 'FAILED' } });
      return res.status(502).json({ error: err.message });
    }

    await prisma.topup.update({
      where: { id: topup.id },
      data: { snapToken: snap.snapToken, snapRedirectUrl: snap.snapRedirectUrl }
    });

    res.status(201).json({
      ...shapeTopup(topup),
      amount: n(topup.amount),
      ...snap
    });
  } catch (err) {
    console.error('[wallet] topup gagal:', err);
    res.status(500).json({ error: 'Terjadi kesalahan saat membuat top up' });
  }
});

// daftar topup milik user
router.get('/topups', authenticateToken, async (req, res) => {
  try {
    const topups = await prisma.topup.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    res.json(topups.map(shapeTopup));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
