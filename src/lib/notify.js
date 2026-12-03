const { sendMail } = require('./mailer');
const { getFrontendUrl } = require('./config');
const { STATUS_LABEL } = require('./status');

const rupiah = (v) => `Rp ${Number(v || 0).toLocaleString('id-ID')}`;

const sendOrderStatusEmail = async (order, status) => {
  if (!order || !order.contactEmail) return false;
  const label = STATUS_LABEL[status] || status;
  const items = (order.items || []).map((i) => `- ${i.productName} x${i.quantity}: ${rupiah(i.subtotal)}`).join('\n');
  const trackUrl = `${getFrontendUrl()}/track`;

  return sendMail({
    to: order.contactEmail,
    subject: `[Elfesera] Pesanan ${order.invoiceNumber} - ${label}`,
    text: [
      `Halo,`,
      ``,
      `Status pesanan ${order.invoiceNumber} sekarang: ${label}.`,
      ``,
      items,
      ``,
      `Total: ${rupiah(order.total)}`,
      `Target: ${order.gameUserId}${order.gameServerId ? ` (${order.gameServerId})` : ''}`,
      ``,
      `Cek status: ${trackUrl}`,
      ``,
      `Email ini dikirim otomatis. Jangan balas email ini.`
    ].join('\n')
  });
};

const sendVerificationEmail = async (user, token) => {
  const url = `${getFrontendUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  return sendMail({
    to: user.email,
    subject: '[Elfesera] Verifikasi email',
    text: `Halo ${user.name},\n\nVerifikasi email kamu lewat link ini (berlaku 24 jam):\n${url}\n\nAbaikan email ini kalau kamu tidak mendaftar.`
  });
};

const sendPasswordResetEmail = async (user, token) => {
  const url = `${getFrontendUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  return sendMail({
    to: user.email,
    subject: '[Elfesera] Reset password',
    text: `Halo ${user.name},\n\nKami menerima permintaan reset password. Link berlaku 1 jam:\n${url}\n\nKalau bukan kamu, abaikan email ini. Password tidak berubah.`
  });
};

module.exports = { sendOrderStatusEmail, sendVerificationEmail, sendPasswordResetEmail };
