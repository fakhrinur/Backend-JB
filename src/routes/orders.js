const express = require('express');
const prisma = require('../lib/prisma');
const { verifySignature } = require('../lib/midtrans');
const { optionalAuth, authenticateToken } = require('../middleware/auth');
const { shapeOrder, shapePublicOrder, orderStatusFromPayment, n } = require('../lib/shape');
const { calculateFlexiblePrice } = require('../lib/flexible');
const { invoiceNumber } = require('../lib/ids');
const { buildSnapParams, createSnap } = require('../lib/payments');
const { debitWallet, creditWallet } = require('../lib/wallet');
const { STATUS_LABEL } = require('../lib/status');
const { logAudit } = require('../lib/audit');
const { sendOrderStatusEmail } = require('../lib/notify');

const router = express.Router();

const normalizeEmail = (v) => (v === undefined || v === null ? '' : String(v).trim().toLowerCase());
const normalizePhone = (v) => (v === undefined || v === null ? '' : String(v).replace(/\D/g, ''));
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254;
const isTargetId = (v) => /^[A-Za-z0-9_]{3,20}$/.test(v) || /^\d{5,20}$/.test(v);

const mapPaymentStatus = (transactionStatus, fraudStatus) => {
  if (transactionStatus === 'capture') return fraudStatus === 'accept' ? 'SUCCESS' : 'PENDING';
  if (transactionStatus === 'settlement') return 'SUCCESS';
  if (transactionStatus === 'pending') return 'PENDING';
  if (transactionStatus === 'expire') return 'EXPIRED';
  if (transactionStatus === 'refund' || transactionStatus === 'partial_refund') return 'REFUNDED';
  if (transactionStatus === 'deny' || transactionStatus === 'cancel' || transactionStatus === 'failure') return 'FAILED';
  return null;
};

const createOrderWithInvoice = async (tx, data) => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await tx.order.create({ data: { ...data, invoiceNumber: invoiceNumber() } });
    } catch (err) {
      if (err.code === 'P2002' && attempt < 2) continue;
      throw err;
    }
  }
  throw new Error('Gagal membuat nomor invoice');
};

// Preview flexible price endpoint
router.get('/pricing/flexible', (req, res) => {
  try {
    const robux = req.query.robux ? Number(req.query.robux) : 100;
    const calc = calculateFlexiblePrice(robux);
    res.json({
      ...calc,
      total: n(calc.total),
      fullHundredCost: n(calc.fullHundredCost),
      remainderCost: n(calc.remainderCost)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// FR-018 s/d FR-021: buat pesanan (produk tetap atau flexible robux)
router.post('/orders', optionalAuth, async (req, res) => {
  try {
    const {
      productId,
      robuxAmount,
      categoryId: reqCategoryId,
      quantity = 1,
      gameUserId,
      targetUserId,
      gameServerId,
      targetServerId,
      email,
      phone,
      whatsapp,
      notes,
      paymentMethod = 'GATEWAY'
    } = req.body;

    const recipient = String(gameUserId || targetUserId || '').trim();
    if (!recipient) return res.status(400).json({ error: 'Username/ID penerima wajib diisi' });
    if (!isTargetId(recipient)) {
      return res.status(400).json({ error: 'Username/ID penerima tidak valid (3-20 huruf/angka/underscore)' });
    }

    const contactEmailRaw = normalizeEmail(email || (req.user ? req.user.email : ''));
    if (contactEmailRaw && !isEmail(contactEmailRaw)) {
      return res.status(400).json({ error: 'Format email tidak valid' });
    }
    const contactPhone = normalizePhone(phone || whatsapp);
    if (contactPhone && (contactPhone.length < 8 || contactPhone.length > 15)) {
      return res.status(400).json({ error: 'Nomor HP/WhatsApp tidak valid' });
    }
    if (!contactEmailRaw && !contactPhone) {
      return res.status(400).json({ error: 'Email atau nomor HP wajib diisi untuk cek status pesanan' });
    }
    if (!productId && !robuxAmount) return res.status(400).json({ error: 'Produk atau jumlah Robux wajib diisi' });

    const notesClean = notes ? String(notes).trim().slice(0, 300) : null;

    let subtotal;
    let total;
    let categoryId;
    let itemData;

    if (robuxAmount !== undefined && robuxAmount !== null && robuxAmount !== '') {
      let calc;
      try {
        calc = calculateFlexiblePrice(robuxAmount);
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }

      subtotal = calc.total;
      total = calc.total;

      if (reqCategoryId) {
        const cat = await prisma.category.findUnique({ where: { id: reqCategoryId } });
        if (!cat || !cat.isActive) return res.status(400).json({ error: 'Kategori tidak tersedia' });
        categoryId = cat.id;
      } else {
        const cat = await prisma.category.findFirst({ where: { slug: 'roblox', isActive: true } });
        if (!cat) return res.status(400).json({ error: 'Kategori Roblox tidak ditemukan' });
        categoryId = cat.id;
      }

      itemData = {
        productId: null,
        productName: `${calc.robuxAmount} Robux (Flexible)`,
        productNominal: String(calc.robuxAmount),
        unitPrice: calc.total / BigInt(calc.robuxAmount),
        quantity: 1,
        subtotal: calc.total
      };
    } else {
      const qty = Number(quantity);
      if (!Number.isInteger(qty) || qty < 1 || qty > 10) {
        return res.status(400).json({ error: 'Jumlah harus bilangan bulat 1-10' });
      }

      const product = await prisma.product.findUnique({ where: { id: productId }, include: { category: true } });
      if (!product || !product.isActive || !product.category.isActive) {
        return res.status(400).json({ error: 'Produk tidak tersedia' });
      }

      const unitPrice = product.price;
      subtotal = unitPrice * BigInt(qty);
      total = subtotal;
      categoryId = product.categoryId;

      itemData = {
        productId: product.id,
        productName: product.name,
        productNominal: product.nominal,
        unitPrice,
        quantity: qty,
        subtotal
      };
    }

    const gameServerIdClean = (gameServerId || targetServerId) ? String(gameServerId || targetServerId).slice(0, 30) : null;

    const orderData = {
      userId: req.user ? req.user.id : null,
      categoryId,
      subtotal,
      discount: 0n,
      total,
      contactEmail: contactEmailRaw || null,
      contactPhone: contactPhone || null,
      gameUserId: recipient,
      gameServerId: gameServerIdClean,
      notes: notesClean,
      deliveryStatus: 'PENDING',
      items: { create: [itemData] }
    };

    // FR-031: pembayaran via wallet (potong saldo atomik, satu query bersyarat)
    if (String(paymentMethod).toUpperCase() === 'WALLET') {
      if (!req.user) return res.status(401).json({ error: 'Login diperlukan untuk membayar dengan wallet' });

      try {
        const order = await prisma.$transaction(async (tx) => {
          const created = await createOrderWithInvoice(tx, {
            ...orderData,
            status: 'PAID',
            paidAt: new Date(),
            payments: {
              create: [
                {
                  provider: 'WALLET',
                  providerRef: invoiceNumber(),
                  idempotencyKey: `WALLET-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                  status: 'SUCCESS',
                  method: 'WALLET',
                  amount: total,
                  paidAt: new Date()
                }
              ]
            }
          });

          await debitWallet(tx, {
            userId: req.user.id,
            amount: total,
            type: 'PURCHASE',
            referenceType: 'ORDER',
            referenceId: created.id,
            description: `Pembayaran pesanan ${created.invoiceNumber}`
          });

          await tx.auditLog.create({
            data: {
              userId: req.user.id,
              action: 'ORDER_CREATE_WALLET',
              entity: 'Order',
              entityId: created.id,
              after: { invoice: created.invoiceNumber, total: n(total) },
              ipAddress: req.ip
            }
          });

          return tx.order.findUnique({
            where: { id: created.id },
            include: { items: true, payments: true, category: true, user: true }
          });
        });

        void sendOrderStatusEmail(order, 'PAID');
        return res.status(201).json(shapeOrder(order));
      } catch (err) {
        if (err.code === 'INSUFFICIENT_BALANCE' || err.code === 'NO_WALLET') {
          return res.status(400).json({ error: err.message });
        }
        throw err;
      }
    }

    // FR-024: pembayaran via payment gateway
    const created = await prisma.$transaction(async (tx) => {
      const order = await createOrderWithInvoice(tx, {
        ...orderData,
        status: 'PENDING_PAYMENT',
        payments: {
          create: [
            {
              provider: 'MIDTRANS',
              providerRef: invoiceNumber(),
              idempotencyKey: `MIDTRANS-${Date.now()}-${Math.random().toString(36).slice(2)}`,
              status: 'PENDING',
              amount: total
            }
          ]
        }
      });
      await tx.auditLog.create({
        data: {
          userId: req.user ? req.user.id : null,
          action: 'ORDER_CREATE',
          entity: 'Order',
          entityId: order.id,
          after: { invoice: order.invoiceNumber, total: n(total) },
          ipAddress: req.ip
        }
      });
      return tx.order.findUnique({
        where: { id: order.id },
        include: { items: true, payments: true, category: true, user: true }
      });
    });

    let snap;
    try {
      snap = await createSnap(
        buildSnapParams({
          reference: created.payments[0].providerRef,
          amount: total,
          itemName: created.category ? `${created.category.name} - ${itemData.productName}` : itemData.productName,
          customer: {
            first_name: recipient.slice(0, 50),
            email: created.contactEmail || undefined,
            phone: created.contactPhone || undefined
          }
        })
      );
    } catch (err) {
      await prisma.$transaction(async (tx) => {
        await tx.payment.update({
          where: { id: created.payments[0].id },
          data: { status: 'FAILED' }
        });
        await tx.order.update({ where: { id: created.id }, data: { status: 'CANCELLED' } });
        await logAudit(tx, {
          userId: req.user ? req.user.id : null,
          action: 'ORDER_PAYMENT_GATEWAY_ERROR',
          entity: 'Order',
          entityId: created.id,
          after: { invoice: created.invoiceNumber, code: err.code || 'UNKNOWN' },
          ipAddress: req.ip
        });
      });
      return res.status(502).json({ error: err.message });
    }

    await prisma.payment.update({
      where: { id: created.payments[0].id },
      data: { snapToken: snap.snapToken, snapRedirectUrl: snap.snapRedirectUrl }
    });

    const fresh = await prisma.order.findUnique({
      where: { id: created.id },
      include: { items: true, payments: true, category: true, user: true }
    });

    res.status(201).json({ ...shapeOrder(fresh), ...snap });
  } catch (err) {
    console.error('[orders] create gagal:', err);
    res.status(500).json({ error: 'Terjadi kesalahan saat membuat pesanan' });
  }
});

// FR-021: riwayat pesanan customer
router.get('/my/orders', authenticateToken, async (req, res) => {
  try {
    const orders = await prisma.order.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      include: { items: true, payments: true, category: true, user: true }
    });
    res.json(orders.map(shapeOrder));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-022: detail status pesanan (publik: invoice + email/nomor HP harus cocok)
router.get('/orders/:id', optionalAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const email = normalizeEmail(req.query.email);
    const phone = normalizePhone(req.query.phone);

    const order = await prisma.order.findFirst({
      where: { OR: [{ id }, { invoiceNumber: id }] },
      include: { items: true, payments: true, category: true, user: true }
    });

    // Selalu 404 kalau tidak ada/tidak cocok, supaya tidak bisa dienumerasi.
    if (!order) return res.status(404).json({ error: 'Pesanan tidak ditemukan atau kontak tidak cocok' });

    const isOwner = Boolean(req.user && order.userId && order.userId === req.user.id);
    const emailOk = email && order.contactEmail && email === order.contactEmail.toLowerCase();
    const phoneOk =
      phone &&
      order.contactPhone &&
      phone.length >= 8 &&
      normalizePhone(order.contactPhone).endsWith(phone.slice(-9));

    if (!isOwner && !emailOk && !phoneOk) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan atau kontak tidak cocok' });
    }

    res.json(isOwner ? shapeOrder(order) : shapePublicOrder(order));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const requireNotifFields = (notif) =>
  Boolean(notif && notif.order_id && notif.status_code !== undefined && notif.gross_amount !== undefined && notif.signature_key);

const amountsMatch = (grossAmount, expected) => Number(grossAmount) === Number(expected);

// FR-025 s/d FR-027: webhook payment gateway
router.post('/webhook/midtrans', async (req, res) => {
  const notif = req.body || {};

  if (!requireNotifFields(notif)) {
    return res.status(400).json({ error: 'Payload notifikasi tidak lengkap' });
  }

  const { order_id, status_code, gross_amount, signature_key, transaction_status, fraud_status, payment_type } = notif;

  if (!verifySignature(order_id, status_code, gross_amount, signature_key)) {
    console.warn(`[webhook] signature tidak valid untuk ${order_id}`);
    return res.status(401).json({ error: 'Signature tidak valid' });
  }

  const newStatus = mapPaymentStatus(transaction_status, fraud_status);
  if (!newStatus) return res.status(400).json({ error: 'transaction_status tidak dikenal' });

  try {
    if (String(order_id).startsWith('TOPUP-')) {
      const result = await prisma.$transaction(async (tx) => {
        const topup = await tx.topup.findUnique({ where: { reference: order_id } });
        if (!topup) throw Object.assign(new Error('Topup tidak ditemukan'), { code: 'NOT_FOUND' });
        if (!amountsMatch(gross_amount, topup.amount)) {
          throw Object.assign(new Error('gross_amount tidak cocok dengan nominal topup'), { code: 'AMOUNT_MISMATCH' });
        }

        if (newStatus === 'SUCCESS') {
          // Claim atomik: hanya satu notifikasi yang boleh menaikkan PENDING -> SUCCESS.
          const claimed = await tx.topup.updateMany({
            where: { id: topup.id, status: 'PENDING' },
            data: { status: 'SUCCESS', paidAt: new Date(), rawPayload: notif }
          });
          if (claimed.count === 0) return 'IGNORED';

          await creditWallet(tx, {
            walletId: topup.walletId,
            amount: topup.amount,
            type: 'TOPUP',
            referenceType: 'TOPUP',
            referenceId: topup.id,
            description: `Top up saldo ${topup.reference}`
          });

          return 'CREDITED';
        }

        if (newStatus === 'EXPIRED' || newStatus === 'FAILED') {
          await tx.topup.updateMany({
            where: { id: topup.id, status: 'PENDING' },
            data: { status: newStatus, rawPayload: notif }
          });
        }
        return 'IGNORED';
      });

      return res.json({ status: 'OK', result });
    }

    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({ where: { providerRef: order_id } });
      if (!payment) throw Object.assign(new Error('Pembayaran tidak ditemukan'), { code: 'NOT_FOUND' });
      if (!amountsMatch(gross_amount, payment.amount)) {
        throw Object.assign(new Error('gross_amount tidak cocok dengan nominal pembayaran'), { code: 'AMOUNT_MISMATCH' });
      }

      const order = await tx.order.findUnique({ where: { id: payment.orderId } });

      // Monoton: status tidak boleh mundur.
      if (payment.status === 'REFUNDED') return 'IGNORED';
      if (payment.status === 'SUCCESS' && newStatus !== 'REFUNDED') return 'IGNORED';
      if (['FAILED', 'EXPIRED'].includes(payment.status) && newStatus === 'PENDING') return 'IGNORED';

      if (newStatus === 'PENDING') {
        await tx.payment.update({ where: { id: payment.id }, data: { method: payment_type || payment.method, rawPayload: notif } });
        return 'IGNORED';
      }

      // Notifikasi sukses telat setelah order ditutup admin: jangan hidupkan lagi.
      if (newStatus === 'SUCCESS' && ['CANCELLED', 'REFUNDED', 'FAILED'].includes(order.status)) {
        await logAudit(tx, {
          userId: null,
          action: 'PAYMENT_AFTER_TERMINAL',
          entity: 'Order',
          entityId: order.id,
          after: { invoice: order.invoiceNumber, orderStatus: order.status, gross_amount },
          ipAddress: req.ip
        });
        console.error(`[webhook] pembayaran sukses setelah order ${order.invoiceNumber} berstatus ${order.status}. Perlu review manual.`);
        return 'NEEDS_REVIEW';
      }

      const paidAt = newStatus === 'SUCCESS' ? new Date() : payment.paidAt;
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: newStatus, method: payment_type || payment.method, paidAt, rawPayload: notif }
      });

      const orderStatus = orderStatusFromPayment(newStatus);
      const orderData = { status: orderStatus };
      if (newStatus === 'SUCCESS') orderData.paidAt = paidAt;
      await tx.order.update({ where: { id: order.id }, data: orderData });

      await logAudit(tx, {
        userId: null,
        action: 'PAYMENT_WEBHOOK',
        entity: 'Order',
        entityId: order.id,
        before: { paymentStatus: payment.status, orderStatus: order.status },
        after: { paymentStatus: newStatus, orderStatus },
        ipAddress: req.ip
      });

      return { result: 'UPDATED', status: orderStatus };
    });

    if (typeof result === 'object' && result.status === 'PAID') {
      const order = await prisma.order.findFirst({
        where: { payments: { some: { providerRef: order_id } } },
        include: { items: true }
      });
      void sendOrderStatusEmail(order, 'PAID');
    }

    res.json({ status: 'OK', result: typeof result === 'object' ? result.result : result });
  } catch (err) {
    if (err.code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
    if (err.code === 'AMOUNT_MISMATCH') {
      console.error(`[webhook] ${err.message} untuk ${order_id}`);
      return res.status(400).json({ error: err.message });
    }
    console.error('[webhook] gagal:', err);
    res.status(500).json({ error: 'Gagal memproses notifikasi' });
  }
});

module.exports = { router };
