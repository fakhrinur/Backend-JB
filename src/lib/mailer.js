const nodemailer = require('nodemailer');
const { isMailConfigured } = require('./config');

let transporter = null;

const getTransporter = () => {
  if (!isMailConfigured()) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
  }
  return transporter;
};

// Best effort: email gagal tidak boleh menggagalkan transaksi.
const sendMail = async ({ to, subject, text, html }) => {
  if (!to || !isMailConfigured()) return false;
  try {
    await getTransporter().sendMail({
      from: process.env.MAIL_FROM,
      to,
      subject,
      text,
      html: html || undefined
    });
    return true;
  } catch (err) {
    console.error('[mail] gagal kirim:', err.message);
    return false;
  }
};

module.exports = { sendMail, isMailConfigured };
