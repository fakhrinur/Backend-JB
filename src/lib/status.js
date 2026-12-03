const ORDER_STATUSES = ['PENDING_PAYMENT', 'PAID', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED', 'REFUNDED'];

// Transisi status order yang diizinkan admin. Terminal = tidak bisa keluar lagi.
const ORDER_TRANSITIONS = {
  PENDING_PAYMENT: ['PAID', 'CANCELLED', 'FAILED'],
  PAID: ['PROCESSING', 'COMPLETED', 'CANCELLED', 'FAILED', 'REFUNDED'],
  PROCESSING: ['COMPLETED', 'CANCELLED', 'FAILED', 'REFUNDED'],
  COMPLETED: ['REFUNDED'],
  FAILED: [],
  CANCELLED: [],
  REFUNDED: []
};

const DELIVERY_TRANSITIONS = {
  PENDING: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: []
};

const REFUND_STATUSES = new Set(['FAILED', 'CANCELLED', 'REFUNDED']);

const canTransitionOrder = (from, to) => Boolean(ORDER_TRANSITIONS[from]?.includes(to));
const canTransitionDelivery = (from, to) => Boolean(DELIVERY_TRANSITIONS[from]?.includes(to));

const STATUS_LABEL = {
  PENDING_PAYMENT: 'Menunggu Pembayaran',
  PAID: 'Dibayar',
  PROCESSING: 'Diproses',
  COMPLETED: 'Selesai',
  FAILED: 'Gagal',
  CANCELLED: 'Dibatalkan',
  REFUNDED: 'Direfund'
};

module.exports = {
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  DELIVERY_TRANSITIONS,
  REFUND_STATUSES,
  canTransitionOrder,
  canTransitionDelivery,
  STATUS_LABEL
};
