const express = require('express');
const prisma = require('../lib/prisma');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { logAudit } = require('../lib/audit');
const { canTransitionOrder, canTransitionDelivery, REFUND_STATUSES } = require('../lib/status');
const { refundOrderToWallet } = require('../lib/wallet');
const { sendOrderStatusEmail } = require('../lib/notify');
const {
  shapeCategory,
  shapeProduct,
  shapeOrder,
  shapePayment,
  shapeTopup,
  shapeWalletTx,
  n,
  ALLOWED_ORDER_STATUSES,
  ALLOWED_DELIVERY_STATUSES
} = require('../lib/shape');

const router = express.Router();
router.use(authenticateToken, requireAdmin);

const toBig = (v) => BigInt(Math.round(Number(v)));

// Pagination opt-in: kirim ?page=1 untuk dapat { data, total, page, pageSize }.
// Tanpa ?page tetap array (kompatibel dengan dashboard lama).
const pagination = (req) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.pageSize, 10) || 20));
  return {
    page,
    pageSize,
    skip: (page - 1) * pageSize,
    take: pageSize,
    enabled: req.query.page !== undefined
  };
};

const computePrice = ({ pricingMode, price, costPrice, marginPercent }) => {
  if (pricingMode === 'AUTOMATIC') {
    const cost = Number(costPrice);
    const margin = Number(marginPercent);
    if (!Number.isFinite(cost) || cost <= 0) throw new Error('Harga modal harus lebih dari 0');
    if (!Number.isFinite(margin) || margin < 0 || margin > 1000) throw new Error('Margin harus antara 0-1000%');
    return toBig(cost * (1 + margin / 100));
  }
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) throw new Error('Harga jual harus lebih dari 0');
  return toBig(p);
};

// FR-034
router.get('/stats', async (req, res) => {
  try {
    const [totalUsers, totalProducts, totalOrders, paidOrders, pendingProcessing, payments, recentOrders] =
      await Promise.all([
        prisma.user.count({ where: { role: 'USER' } }),
        prisma.product.count({ where: { isActive: true } }),
        prisma.order.count(),
        prisma.order.findMany({ where: { status: { in: ['PAID', 'PROCESSING', 'COMPLETED'] } } }),
        prisma.order.count({ where: { status: 'PAID' } }),
        prisma.payment.count({ where: { status: 'SUCCESS' } }),
        prisma.order.findMany({
          take: 10,
          orderBy: { createdAt: 'desc' },
          include: { items: true, payments: true, category: true, user: true }
        })
      ]);

    const totalRevenue = paidOrders.reduce((acc, o) => acc + o.total, 0n);

    res.json({
      totalUsers,
      totalProducts,
      totalOrders,
      totalRevenue: n(totalRevenue),
      totalTransactions: payments,
      pendingProcessing,
      recentOrders: recentOrders.map(shapeOrder)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-035
router.get('/users', async (req, res) => {
  try {
    const p = pagination(req);
    const where = {};
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...(p.enabled ? { skip: p.skip, take: p.take } : {}),
        include: { wallet: true, _count: { select: { orders: true } } }
      }),
      prisma.user.count({ where })
    ]);
    const rows = users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      role: u.role,
      isActive: u.isActive,
      createdAt: u.createdAt,
      orders: u._count.orders,
      balance: u.wallet ? n(u.wallet.balance) : 0
    }));
    res.json(p.enabled ? { data: rows, total, page: p.page, pageSize: p.pageSize } : rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/users/:id/status', async (req, res) => {
  try {
    const { isActive } = req.body;
    const before = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!before) return res.status(404).json({ error: 'User tidak ditemukan' });
    if (before.role === 'ADMIN') return res.status(400).json({ error: 'Tidak dapat menonaktifkan admin' });

    const user = await prisma.user.update({ where: { id: req.params.id }, data: { isActive: Boolean(isActive) } });
    await logAudit(prisma, {
      userId: req.user.id,
      action: 'USER_STATUS_UPDATE',
      entity: 'User',
      entityId: user.id,
      before: { isActive: before.isActive },
      after: { isActive: user.isActive },
      ipAddress: req.ip
    });
    res.json({ id: user.id, isActive: user.isActive });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-032, FR-033
router.post('/users/:id/wallet/adjust', async (req, res) => {
  try {
    const amount = Number(req.body.amount);
    const reason = (req.body.reason || '').trim();
    if (!Number.isInteger(amount) || amount === 0) return res.status(400).json({ error: 'Nominal penyesuaian tidak valid' });
    if (!reason) return res.status(400).json({ error: 'Alasan penyesuaian wajib diisi' });

    const user = await prisma.user.findUnique({ where: { id: req.params.id }, include: { wallet: true } });
    if (!user) return res.status(404).json({ error: 'User tidak ditemukan' });

    const value = BigInt(amount);

    const result = await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id, balance: 0n }
      });

      // Atomik: increment untuk kredit, decrement bersyarat untuk debit.
      if (value > 0n) {
        await tx.wallet.update({ where: { id: wallet.id }, data: { balance: { increment: value } } });
      } else {
        const updated = await tx.wallet.updateMany({
          where: { id: wallet.id, balance: { gte: -value } },
          data: { balance: { decrement: -value } }
        });
        if (updated.count === 0) throw Object.assign(new Error('Saldo tidak boleh negatif'), { code: 'NEGATIVE' });
      }

      const after = await tx.wallet.findUnique({ where: { id: wallet.id } });
      const balanceAfter = after.balance;
      const balanceBefore = balanceAfter - value;

      const trx = await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          type: 'ADJUSTMENT',
          amount: value,
          balanceBefore,
          balanceAfter,
          referenceType: 'ADJUSTMENT',
          referenceId: null,
          description: reason
        }
      });
      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'WALLET_ADJUSTMENT',
          entity: 'Wallet',
          entityId: wallet.id,
          before: { balance: n(balanceBefore) },
          after: { balance: n(balanceAfter), amount, reason },
          ipAddress: req.ip
        }
      });
      return { wallet: after, trx, balanceAfter };
    });

    res.json({
      balance: n(result.balanceAfter),
      transaction: shapeWalletTx(result.trx)
    });
  } catch (err) {
    if (err.code === 'NEGATIVE') return res.status(400).json({ error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// FR-013: kategori
router.get('/categories', async (req, res) => {
  try {
    const categories = await prisma.category.findMany({
      orderBy: { sortOrder: 'asc' },
      include: { products: { orderBy: { createdAt: 'asc' } } }
    });
    res.json(categories.map(shapeCategory));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/categories', async (req, res) => {
  try {
    const { name, slug, label, image, description, requiresServerId, isActive, sortOrder } = req.body;
    if (!name || !slug) return res.status(400).json({ error: 'Nama dan slug wajib diisi' });
    const category = await prisma.category.create({
      data: {
        name,
        slug,
        label: label || null,
        image: image || null,
        description: description || null,
        requiresServerId: Boolean(requiresServerId),
        isActive: isActive === undefined ? true : Boolean(isActive),
        sortOrder: Number(sortOrder) || 0
      },
      include: { products: true }
    });
    await logAudit(prisma, {
      userId: req.user.id,
      action: 'CATEGORY_CREATE',
      entity: 'Category',
      entityId: category.id,
      after: category,
      ipAddress: req.ip
    });
    res.status(201).json(shapeCategory(category));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/categories/:id', async (req, res) => {
  try {
    const before = await prisma.category.findUnique({ where: { id: req.params.id } });
    if (!before) return res.status(404).json({ error: 'Kategori tidak ditemukan' });
    const { name, slug, label, image, description, requiresServerId, isActive, sortOrder } = req.body;
    const category = await prisma.category.update({
      where: { id: req.params.id },
      data: {
        name: name ?? before.name,
        slug: slug ?? before.slug,
        label: label === undefined ? before.label : label,
        image: image === undefined ? before.image : image,
        description: description === undefined ? before.description : description,
        requiresServerId: requiresServerId === undefined ? before.requiresServerId : Boolean(requiresServerId),
        isActive: isActive === undefined ? before.isActive : Boolean(isActive),
        sortOrder: sortOrder === undefined ? before.sortOrder : Number(sortOrder)
      },
      include: { products: true }
    });
    await logAudit(prisma, {
      userId: req.user.id,
      action: 'CATEGORY_UPDATE',
      entity: 'Category',
      entityId: category.id,
      before,
      after: category,
      ipAddress: req.ip
    });
    res.json(shapeCategory(category));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/categories/:id', async (req, res) => {
  try {
    const category = await prisma.category.findUnique({ where: { id: req.params.id }, include: { products: true } });
    if (!category) return res.status(404).json({ error: 'Kategori tidak ditemukan' });

    const hasOrders = await prisma.order.count({ where: { categoryId: category.id } });
    if (hasOrders > 0) {
      await prisma.category.update({ where: { id: category.id }, data: { isActive: false } });
      await prisma.product.updateMany({ where: { categoryId: category.id }, data: { isActive: false } });
      await logAudit(prisma, {
        userId: req.user.id,
        action: 'CATEGORY_DEACTIVATE',
        entity: 'Category',
        entityId: category.id,
        before: category,
        ipAddress: req.ip
      });
      return res.json({ message: 'Kategori dinonaktifkan (memiliki riwayat transaksi)' });
    }

    await prisma.product.deleteMany({ where: { categoryId: category.id } });
    await prisma.category.delete({ where: { id: category.id } });
    await logAudit(prisma, {
      userId: req.user.id,
      action: 'CATEGORY_DELETE',
      entity: 'Category',
      entityId: category.id,
      before: category,
      ipAddress: req.ip
    });
    res.json({ message: 'Kategori dihapus' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-010 s/d FR-017: produk & harga
router.get('/products', async (req, res) => {
  try {
    const products = await prisma.product.findMany({
      orderBy: [{ categoryId: 'asc' }, { price: 'asc' }],
      include: { category: true }
    });
    res.json(
      products.map((p) => ({
        ...shapeProduct(p),
        category: { id: p.category.id, name: p.category.name }
      }))
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/products', async (req, res) => {
  try {
    const { categoryId, name, nominal, sku, price, costPrice, marginPercent, pricingMode, description, isActive } = req.body;
    if (!categoryId || !name || !nominal) return res.status(400).json({ error: 'Kategori, nama, dan nominal wajib diisi' });

    const mode = pricingMode === 'AUTOMATIC' ? 'AUTOMATIC' : 'MANUAL';
    let finalPrice;
    try {
      finalPrice = computePrice({ pricingMode: mode, price, costPrice, marginPercent });
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }

    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          categoryId,
          name,
          nominal: String(nominal),
          sku: sku || null,
          price: finalPrice,
          costPrice: costPrice ? toBig(costPrice) : null,
          marginPercent: marginPercent === undefined || marginPercent === null || marginPercent === '' ? null : Number(marginPercent),
          pricingMode: mode,
          description: description || null,
          isActive: isActive === undefined ? true : Boolean(isActive),
          priceHistories: { create: { oldPrice: null, newPrice: finalPrice, changedById: req.user.id, reason: 'Harga awal' } }
        },
        include: { category: true }
      });
      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'PRODUCT_CREATE',
          entity: 'Product',
          entityId: created.id,
          after: { name: created.name, price: n(created.price), mode },
          ipAddress: req.ip
        }
      });
      return created;
    });

    res.status(201).json(shapeProduct(product));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/products/:id', async (req, res) => {
  try {
    const before = await prisma.product.findUnique({ where: { id: req.params.id } });
    if (!before) return res.status(404).json({ error: 'Produk tidak ditemukan' });

    const { name, nominal, sku, price, costPrice, marginPercent, pricingMode, description, isActive, categoryId } = req.body;
    const mode = pricingMode === undefined ? before.pricingMode : pricingMode === 'AUTOMATIC' ? 'AUTOMATIC' : 'MANUAL';

    const priceInput =
      mode === 'AUTOMATIC'
        ? {
            pricingMode: mode,
            costPrice: costPrice === undefined ? before.costPrice : costPrice,
            marginPercent: marginPercent === undefined ? before.marginPercent : marginPercent
          }
        : { pricingMode: mode, price: price === undefined ? before.price : price };

    let finalPrice;
    try {
      finalPrice = computePrice(priceInput);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }

    const product = await prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({
        where: { id: before.id },
        data: {
          categoryId: categoryId || before.categoryId,
          name: name ?? before.name,
          nominal: nominal === undefined ? before.nominal : String(nominal),
          sku: sku === undefined ? before.sku : sku || null,
          price: finalPrice,
          costPrice: costPrice === undefined ? before.costPrice : costPrice ? toBig(costPrice) : null,
          marginPercent:
            marginPercent === undefined
              ? before.marginPercent
              : marginPercent === null || marginPercent === ''
                ? null
                : Number(marginPercent),
          pricingMode: mode,
          description: description === undefined ? before.description : description,
          isActive: isActive === undefined ? before.isActive : Boolean(isActive)
        }
      });

      if (updated.price !== before.price) {
        await tx.productPriceHistory.create({
          data: {
            productId: updated.id,
            oldPrice: before.price,
            newPrice: updated.price,
            changedById: req.user.id,
            reason: req.body.reason || (mode === 'AUTOMATIC' ? 'Automatic pricing' : 'Manual pricing')
          }
        });
      }

      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'PRODUCT_UPDATE',
          entity: 'Product',
          entityId: updated.id,
          before: { name: before.name, price: n(before.price), isActive: before.isActive },
          after: { name: updated.name, price: n(updated.price), isActive: updated.isActive },
          ipAddress: req.ip
        }
      });

      return updated;
    });

    res.json(shapeProduct(product));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/products/:id', async (req, res) => {
  try {
    const before = await prisma.product.findUnique({ where: { id: req.params.id } });
    if (!before) return res.status(404).json({ error: 'Produk tidak ditemukan' });

    const used = await prisma.orderItem.count({ where: { productId: before.id } });
    if (used > 0) {
      await prisma.product.update({ where: { id: before.id }, data: { isActive: false } });
      await logAudit(prisma, {
        userId: req.user.id,
        action: 'PRODUCT_DEACTIVATE',
        entity: 'Product',
        entityId: before.id,
        before,
        ipAddress: req.ip
      });
      return res.json({ message: 'Produk dinonaktifkan (memiliki riwayat transaksi)' });
    }

    await prisma.product.delete({ where: { id: before.id } });
    await logAudit(prisma, {
      userId: req.user.id,
      action: 'PRODUCT_DELETE',
      entity: 'Product',
      entityId: before.id,
      before,
      ipAddress: req.ip
    });
    res.json({ message: 'Produk dihapus' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/products/:id/price-histories', async (req, res) => {
  try {
    const histories = await prisma.productPriceHistory.findMany({
      where: { productId: req.params.id },
      orderBy: { createdAt: 'desc' },
      include: { changedBy: { select: { id: true, name: true, email: true } } }
    });
    res.json(
      histories.map((h) => ({
        id: h.id,
        oldPrice: n(h.oldPrice),
        newPrice: n(h.newPrice),
        reason: h.reason,
        changedBy: h.changedBy,
        createdAt: h.createdAt
      }))
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-036, FR-023
router.get('/orders', async (req, res) => {
  try {
    const { status } = req.query;
    const p = pagination(req);
    const where = status ? { status } : undefined;
    const [orders, total] = await Promise.all([
      prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...(p.enabled ? { skip: p.skip, take: p.take } : {}),
        include: { items: true, payments: true, category: true, user: true }
      }),
      prisma.order.count({ where })
    ]);
    const rows = orders.map(shapeOrder);
    res.json(p.enabled ? { data: rows, total, page: p.page, pageSize: p.pageSize } : rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/orders/:id/status', async (req, res) => {
  try {
    const { status, adminNotes, reason, confirmGatewayRefund } = req.body;
    if (!ALLOWED_ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'Status tidak valid' });

    const before = await prisma.order.findUnique({
      where: { id: req.params.id },
      include: { payments: true }
    });
    if (!before) return res.status(404).json({ error: 'Pesanan tidak ditemukan' });

    if (before.status === status) {
      const same = await prisma.order.findUnique({
        where: { id: before.id },
        include: { items: true, payments: true, category: true, user: true }
      });
      return res.json(shapeOrder(same));
    }

    if (!canTransitionOrder(before.status, status)) {
      return res.status(400).json({
        error: `Transisi status tidak diizinkan: ${before.status} -> ${status}`
      });
    }

    const paid = (before.payments || []).some((p) => p.status === 'SUCCESS');
    if (['PROCESSING', 'COMPLETED'].includes(status) && !paid) {
      return res.status(400).json({ error: 'Pesanan belum lunas. Status hanya bisa diubah setelah pembayaran SUCCESS.' });
    }

    if (REFUND_STATUSES.has(status) && (!reason || String(reason).trim().length < 5)) {
      return res.status(400).json({ error: 'Alasan pembatalan/refund wajib diisi (minimal 5 karakter)' });
    }

    const gatewayPaid = (before.payments || []).some((p) => p.provider === 'MIDTRANS' && p.status === 'SUCCESS');
    if (status === 'REFUNDED' && gatewayPaid && confirmGatewayRefund !== true) {
      return res.status(400).json({
        error: 'Refund gateway Midtrans harus dilakukan di dashboard Midtrans dulu. Kirim confirmGatewayRefund=true setelahnya.'
      });
    }

    const data = { status };
    if (adminNotes !== undefined) data.adminNotes = adminNotes;
    if (status === 'PROCESSING' && !before.processedAt) data.processedAt = new Date();
    if (status === 'COMPLETED') data.completedAt = new Date();

    const order = await prisma.$transaction(async (tx) => {
      // Cegah dua admin mengubah status bersamaan dari status yang sama.
      const claimed = await tx.order.updateMany({
        where: { id: before.id, status: before.status },
        data
      });
      if (claimed.count === 0) {
        throw Object.assign(new Error('Status pesanan sudah berubah. Muat ulang data.'), { code: 'CONFLICT' });
      }

      // Refund otomatis ke wallet (idempoten).
      let refund = null;
      if (REFUND_STATUSES.has(status)) {
        refund = await refundOrderToWallet(tx, before);
      }
      if (status === 'REFUNDED') {
        await tx.payment.updateMany({
          where: { orderId: before.id, status: 'SUCCESS' },
          data: { status: 'REFUNDED' }
        });
      }

      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'ORDER_STATUS_UPDATE',
          entity: 'Order',
          entityId: before.id,
          before: { status: before.status },
          after: {
            status,
            reason: reason || null,
            refundedToWallet: refund ? n(refund.amount) : 0
          },
          ipAddress: req.ip
        }
      });

      return tx.order.findUnique({
        where: { id: before.id },
        include: { items: true, payments: true, category: true, user: true }
      });
    });

    void sendOrderStatusEmail(order, status);
    res.json(shapeOrder(order));
  } catch (err) {
    if (err.code === 'CONFLICT') return res.status(409).json({ error: err.message });
    console.error('[admin] update status gagal:', err);
    res.status(500).json({ error: 'Gagal mengubah status pesanan' });
  }
});

router.put('/orders/:id/delivery', async (req, res) => {
  try {
    const { deliveryStatus } = req.body;
    if (!ALLOWED_DELIVERY_STATUSES.includes(deliveryStatus)) return res.status(400).json({ error: 'Status pengiriman tidak valid' });

    const before = await prisma.order.findUnique({
      where: { id: req.params.id },
      include: { payments: true }
    });
    if (!before) return res.status(404).json({ error: 'Pesanan tidak ditemukan' });

    if (before.deliveryStatus === deliveryStatus) {
      const same = await prisma.order.findUnique({
        where: { id: before.id },
        include: { items: true, payments: true, category: true, user: true }
      });
      return res.json(shapeOrder(same));
    }

    if (!canTransitionDelivery(before.deliveryStatus, deliveryStatus)) {
      return res.status(400).json({
        error: `Transisi status pengiriman tidak diizinkan: ${before.deliveryStatus} -> ${deliveryStatus}`
      });
    }

    const paid = (before.payments || []).some((p) => p.status === 'SUCCESS');
    if (['PROCESSING', 'COMPLETED'].includes(deliveryStatus) && !paid) {
      return res.status(400).json({ error: 'Pesanan belum lunas. Status pengiriman hanya dapat diubah jika pembayaran SUCCESS.' });
    }

    const data = { deliveryStatus };
    if (deliveryStatus === 'PROCESSING' && !before.processedAt) data.processedAt = new Date();
    if (deliveryStatus === 'COMPLETED') data.completedAt = new Date();

    const order = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: before.id },
        data,
        include: { items: true, payments: true, category: true, user: true }
      });
      await tx.auditLog.create({
        data: {
          userId: req.user.id,
          action: 'ORDER_DELIVERY_STATUS_UPDATE',
          entity: 'Order',
          entityId: updated.id,
          before: { deliveryStatus: before.deliveryStatus },
          after: { deliveryStatus: updated.deliveryStatus },
          ipAddress: req.ip
        }
      });
      return updated;
    });

    res.json(shapeOrder(order));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-037
router.get('/payments', async (req, res) => {
  try {
    const p = pagination(req);
    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        orderBy: { createdAt: 'desc' },
        ...(p.enabled ? { skip: p.skip, take: p.take } : { take: 200 }),
        include: { order: true }
      }),
      prisma.payment.count()
    ]);
    const rows = payments.map(shapePayment);
    res.json(p.enabled ? { data: rows, total, page: p.page, pageSize: p.pageSize } : rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/topups', async (req, res) => {
  try {
    const p = pagination(req);
    const [topups, total] = await Promise.all([
      prisma.topup.findMany({
        orderBy: { createdAt: 'desc' },
        ...(p.enabled ? { skip: p.skip, take: p.take } : { take: 200 }),
        include: { user: true }
      }),
      prisma.topup.count()
    ]);
    const rows = topups.map(shapeTopup);
    res.json(p.enabled ? { data: rows, total, page: p.page, pageSize: p.pageSize } : rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-038
router.get('/reports', async (req, res) => {
  try {
    const to = req.query.to ? new Date(req.query.to) : new Date();
    const from = req.query.from ? new Date(req.query.from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    to.setHours(23, 59, 59, 999);
    from.setHours(0, 0, 0, 0);

    const orders = await prisma.order.findMany({
      where: { createdAt: { gte: from, lte: to } },
      include: { items: true, category: true },
      orderBy: { createdAt: 'asc' }
    });

    const paidStatuses = ['PAID', 'PROCESSING', 'COMPLETED'];
    const paid = orders.filter((o) => paidStatuses.includes(o.status));
    const revenue = paid.reduce((acc, o) => acc + o.total, 0n);

    const daily = {};
    for (const o of paid) {
      const key = o.createdAt.toISOString().slice(0, 10);
      if (!daily[key]) daily[key] = { date: key, orders: 0, revenue: 0 };
      daily[key].orders += 1;
      daily[key].revenue += Number(o.total);
    }

    const perProduct = {};
    for (const o of paid) {
      for (const item of o.items) {
        const key = item.productId || item.productName;
        if (!perProduct[key]) {
          perProduct[key] = { productName: item.productName, quantity: 0, revenue: 0 };
        }
        perProduct[key].quantity += item.quantity;
        perProduct[key].revenue += Number(item.subtotal);
      }
    }

    res.json({
      from,
      to,
      totalOrders: orders.length,
      paidOrders: paid.length,
      totalRevenue: Number(revenue),
      daily: Object.values(daily),
      perProduct: Object.values(perProduct).sort((a, b) => b.revenue - a.revenue)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// FR-039
router.get('/audit-logs', async (req, res) => {
  try {
    const p = pagination(req);
    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        ...(p.enabled ? { skip: p.skip, take: p.take } : { take: 200 }),
        include: { user: { select: { id: true, name: true, email: true } } }
      }),
      prisma.auditLog.count()
    ]);
    res.json(p.enabled ? { data: logs, total, page: p.page, pageSize: p.pageSize } : logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
