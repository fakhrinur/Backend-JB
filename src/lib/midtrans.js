const midtransClient = require('midtrans-client');
const crypto = require('crypto');
const { isMidtransConfigured, getMidtransServerKey, getMidtransClientKey } = require('./config');

let snapClient = null;

const isProduction = () => process.env.MIDTRANS_IS_PRODUCTION === 'true';

// Dibuat lazy: kalau key belum valid, jangan pernah membuat token palsu.
const getSnap = () => {
  if (!isMidtransConfigured()) {
    throw Object.assign(new Error('Pembayaran gateway belum dikonfigurasi oleh admin'), {
      code: 'PAYMENT_NOT_CONFIGURED'
    });
  }
  if (!snapClient) {
    snapClient = new midtransClient.Snap({
      isProduction: isProduction(),
      serverKey: getMidtransServerKey(),
      clientKey: getMidtransClientKey()
    });
  }
  return snapClient;
};

// Fail closed: tanpa server key valid, signature tidak pernah dianggap benar.
const verifySignature = (orderId, statusCode, grossAmount, signatureKey) => {
  const serverKey = getMidtransServerKey();
  if (!isMidtransConfigured()) return false;
  if (!orderId || statusCode === undefined || grossAmount === undefined || !signatureKey) return false;

  const expected = crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
    .digest('hex');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signatureKey), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

module.exports = { getSnap, verifySignature, isMidtransConfigured };
