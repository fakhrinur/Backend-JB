const { Prisma, OrderStatus, PaymentStatus, DeliveryStatus } = require('@prisma/client');

const n = (v) => (v === null || v === undefined ? null : Number(v));
const big = (v) => (v === null || v === undefined ? null : BigInt(Math.round(Number(v))));

const shapeProduct = (p) => ({
  id: p.id,
  categoryId: p.categoryId,
  name: p.name,
  nominal: p.nominal,
  sku: p.sku,
  price: n(p.price),
  costPrice: n(p.costPrice),
  marginPercent: p.marginPercent,
  pricingMode: p.pricingMode,
  description: p.description,
  isActive: p.isActive,
  createdAt: p.createdAt
});

const shapeCategory = (c) => ({
  id: c.id,
  name: c.name,
  slug: c.slug,
  category: c.label || 'Game',
  label: c.label,
  image: c.image,
  description: c.description,
  serverCheck: c.requiresServerId,
  requiresServerId: c.requiresServerId,
  isActive: c.isActive,
  sortOrder: c.sortOrder,
  products: (c.products || []).map(shapeProduct)
});

const shapeOrder = (o) => {
  const payment = (o.payments || [])[0];
  const item = (o.items || [])[0];
  return {
    id: o.id,
    invoiceId: o.invoiceNumber,
    invoiceNumber: o.invoiceNumber,
    status: o.status,
    deliveryStatus: o.deliveryStatus,
    subtotal: n(o.subtotal),
    discount: n(o.discount),
    amount: n(o.total),
    total: n(o.total),
    targetUserId: o.gameUserId,
    targetServerId: o.gameServerId,
    whatsapp: o.contactPhone,
    email: o.contactEmail,
    notes: o.notes,
    adminNotes: o.adminNotes,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
    processedAt: o.processedAt,
    completedAt: o.completedAt,
    game: o.category ? { id: o.category.id, name: o.category.name, slug: o.category.slug } : null,
    product: item
      ? { id: item.productId, name: item.productName, nominal: item.productNominal, price: n(item.unitPrice) }
      : null,
    items: (o.items || []).map((i) => ({
      id: i.id,
      productId: i.productId,
      name: i.productName,
      nominal: i.productNominal,
      unitPrice: n(i.unitPrice),
      quantity: i.quantity,
      subtotal: n(i.subtotal)
    })),
    payment: payment
      ? {
          id: payment.id,
          provider: payment.provider,
          status: payment.status,
          method: payment.method,
          amount: n(payment.amount),
          snapToken: payment.snapToken,
          snapRedirectUrl: payment.snapRedirectUrl,
          paidAt: payment.paidAt
        }
      : null,
    snapToken: payment ? payment.snapToken : null,
    snapRedirectUrl: payment ? payment.snapRedirectUrl : null,
    user: o.user ? { id: o.user.id, name: o.user.name, email: o.user.email } : null
  };
};

// Untuk akses publik (invoice + email/HP cocok). Tanpa kontak, catatan admin,
// data user, atau snap token setelah pembayaran selesai.
const shapePublicOrder = (o) => {
  const payment = (o.payments || [])[0];
  const pending = payment && payment.status === 'PENDING';
  return {
    id: o.id,
    invoiceNumber: o.invoiceNumber,
    status: o.status,
    deliveryStatus: o.deliveryStatus,
    subtotal: n(o.subtotal),
    discount: n(o.discount),
    total: n(o.total),
    targetUserId: o.gameUserId,
    targetServerId: o.gameServerId,
    notes: o.notes,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
    processedAt: o.processedAt,
    completedAt: o.completedAt,
    game: o.category ? { id: o.category.id, name: o.category.name, slug: o.category.slug } : null,
    items: (o.items || []).map((i) => ({
      name: i.productName,
      nominal: i.productNominal,
      unitPrice: n(i.unitPrice),
      quantity: i.quantity,
      subtotal: n(i.subtotal)
    })),
    payment: payment
      ? {
          provider: payment.provider,
          status: payment.status,
          method: payment.method,
          amount: n(payment.amount),
          paidAt: payment.paidAt
        }
      : null,
    ...(pending ? { snapToken: payment.snapToken, snapRedirectUrl: payment.snapRedirectUrl } : {})
  };
};

const shapeWallet = (w) => ({
  id: w.id,
  balance: n(w.balance),
  updatedAt: w.updatedAt
});

const shapeWalletTx = (t) => ({
  id: t.id,
  type: t.type,
  amount: n(t.amount),
  balanceBefore: n(t.balanceBefore),
  balanceAfter: n(t.balanceAfter),
  referenceType: t.referenceType,
  referenceId: t.referenceId,
  description: t.description,
  createdAt: t.createdAt
});

const shapeTopup = (t) => ({
  id: t.id,
  reference: t.reference,
  amount: n(t.amount),
  status: t.status,
  provider: t.provider,
  snapToken: t.snapToken,
  snapRedirectUrl: t.snapRedirectUrl,
  paidAt: t.paidAt,
  createdAt: t.createdAt,
  user: t.user ? { id: t.user.id, name: t.user.name, email: t.user.email } : null
});

const shapePayment = (p) => ({
  id: p.id,
  providerRef: p.providerRef,
  provider: p.provider,
  status: p.status,
  method: p.method,
  amount: n(p.amount),
  paidAt: p.paidAt,
  createdAt: p.createdAt,
  order: p.order ? { id: p.order.id, invoiceNumber: p.order.invoiceNumber, status: p.order.status } : null
});

const orderStatusFromPayment = (paymentStatus) => {
  switch (paymentStatus) {
    case PaymentStatus.SUCCESS:
      return OrderStatus.PAID;
    case PaymentStatus.EXPIRED:
      return OrderStatus.CANCELLED;
    case PaymentStatus.REFUNDED:
      return OrderStatus.REFUNDED;
    case PaymentStatus.FAILED:
      return OrderStatus.FAILED;
    default:
      return OrderStatus.PENDING_PAYMENT;
  }
};

const ALLOWED_ORDER_STATUSES = Object.values(OrderStatus);
const ALLOWED_DELIVERY_STATUSES = Object.values(DeliveryStatus);

module.exports = {
  n,
  big,
  shapeProduct,
  shapeCategory,
  shapeOrder,
  shapePublicOrder,
  shapeWallet,
  shapeWalletTx,
  shapeTopup,
  shapePayment,
  orderStatusFromPayment,
  ALLOWED_ORDER_STATUSES,
  ALLOWED_DELIVERY_STATUSES,
  Prisma
};
