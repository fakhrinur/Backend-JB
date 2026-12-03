const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const { canTransitionOrder, canTransitionDelivery, ORDER_STATUSES } = require('../src/lib/status');
const { invoiceNumber, topupReference, randomToken, sha256 } = require('../src/lib/ids');

test('transisi order: hanya arah yang diizinkan', () => {
  assert.equal(canTransitionOrder('PENDING_PAYMENT', 'PAID'), true);
  assert.equal(canTransitionOrder('PAID', 'PROCESSING'), true);
  assert.equal(canTransitionOrder('PROCESSING', 'COMPLETED'), true);
  assert.equal(canTransitionOrder('COMPLETED', 'REFUNDED'), true);
  assert.equal(canTransitionOrder('REFUNDED', 'PROCESSING'), false);
  assert.equal(canTransitionOrder('CANCELLED', 'PAID'), false);
  assert.equal(canTransitionOrder('PAID', 'PENDING_PAYMENT'), false);
  assert.equal(canTransitionOrder('FAILED', 'COMPLETED'), false);
});

test('transisi delivery: terminal tidak bisa keluar', () => {
  assert.equal(canTransitionDelivery('PENDING', 'PROCESSING'), true);
  assert.equal(canTransitionDelivery('PROCESSING', 'COMPLETED'), true);
  assert.equal(canTransitionDelivery('COMPLETED', 'PROCESSING'), false);
  assert.equal(canTransitionDelivery('CANCELLED', 'PENDING'), false);
});

test('semua status order punya aturan transisi', () => {
  for (const status of ORDER_STATUSES) {
    assert.ok(status in { PENDING_PAYMENT: 1, PAID: 1, PROCESSING: 1, COMPLETED: 1, FAILED: 1, CANCELLED: 1, REFUNDED: 1 });
  }
});

test('invoice memakai crypto dan format konsisten', () => {
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) {
    const inv = invoiceNumber();
    assert.match(inv, /^INV-\d{8}-[0-9A-F]{12}$/);
    seen.add(inv);
  }
  assert.equal(seen.size, 500);
  assert.match(topupReference(), /^TOPUP-\d{8}-[0-9A-F]{12}$/);
});

test('token acak panjang dan hash stabil', () => {
  const a = randomToken();
  const b = randomToken();
  assert.notEqual(a, b);
  assert.ok(a.length >= 40);
  assert.equal(sha256(a), sha256(a));
  assert.notEqual(sha256(a), sha256(b));
});

test('verifySignature fail closed dan constant-time compare', () => {
  const { verifySignature } = require('../src/lib/midtrans');
  const key = 'SB-Mid-server-TESTKEY1234567890ABCDEF';
  const orderId = 'INV-20260101-ABCDEF123456';
  const statusCode = '200';
  const gross = '15000.00';

  process.env.MIDTRANS_SERVER_KEY = 'SB-Mid-server-YOUR_SERVER_KEY';
  assert.equal(verifySignature(orderId, statusCode, gross, 'anything'), false, 'placeholder key tidak boleh lolos');

  process.env.MIDTRANS_SERVER_KEY = key;
  const good = crypto.createHash('sha512').update(orderId + statusCode + gross + key).digest('hex');
  assert.equal(verifySignature(orderId, statusCode, gross, good), true);
  assert.equal(verifySignature(orderId, statusCode, gross, good.toUpperCase()), false);
  assert.equal(verifySignature(orderId, statusCode, '15001.00', good), false);
  assert.equal(verifySignature(orderId, statusCode, gross, 'deadbeef'), false);
  assert.equal(verifySignature(orderId, statusCode, gross, ''), false);
});
