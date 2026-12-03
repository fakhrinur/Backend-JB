const crypto = require('crypto');

const randomCode = (bytes = 6) => crypto.randomBytes(bytes).toString('hex').toUpperCase();

const invoiceNumber = () => {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `INV-${ymd}-${randomCode(6)}`;
};

const topupReference = () => {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `TOPUP-${ymd}-${randomCode(6)}`;
};

const randomToken = () => crypto.randomBytes(32).toString('base64url');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

module.exports = { invoiceNumber, topupReference, randomToken, sha256, randomCode };
