const { getSnap, isMidtransConfigured } = require('./midtrans');

const buildSnapParams = ({ reference, amount, itemName, customer }) => ({
  transaction_details: { order_id: reference, gross_amount: Number(amount) },
  item_details: [{ id: reference, price: Number(amount), quantity: 1, name: String(itemName).slice(0, 50) }],
  customer_details: customer
});

// Tanpa fallback token palsu. Kalau gateway gagal, lempar error yang jelas.
const createSnap = async (params) => {
  if (!isMidtransConfigured()) {
    throw Object.assign(new Error('Pembayaran gateway belum dikonfigurasi oleh admin'), {
      code: 'PAYMENT_NOT_CONFIGURED'
    });
  }
  try {
    const trx = await getSnap().createTransaction(params);
    return { snapToken: trx.token, snapRedirectUrl: trx.redirect_url };
  } catch (err) {
    console.error('[midtrans] createTransaction gagal:', err.message);
    throw Object.assign(new Error('Gagal membuat transaksi pembayaran. Coba lagi beberapa saat.'), {
      code: 'PAYMENT_GATEWAY_ERROR'
    });
  }
};

module.exports = { buildSnapParams, createSnap };
