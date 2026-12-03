const MIN_JWT_SECRET_LENGTH = 32;
const WEAK_SECRET_PATTERN = /secret|changeme|placeholder|your_|example|password/i;

const getJwtSecret = () => (process.env.JWT_SECRET || '').trim();

const assertConfig = () => {
  const problems = [];

  const jwtSecret = getJwtSecret();
  if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
    problems.push(`JWT_SECRET wajib diisi minimal ${MIN_JWT_SECRET_LENGTH} karakter acak`);
  } else if (WEAK_SECRET_PATTERN.test(jwtSecret)) {
    problems.push('JWT_SECRET masih mengandung kata default (secret/password/your_/example)');
  }

  if (!process.env.DATABASE_URL) problems.push('DATABASE_URL wajib diisi');

  if (problems.length) {
    console.error('Konfigurasi backend tidak valid:');
    for (const p of problems) console.error(` - ${p}`);
    console.error('Perbaiki backend/.env lalu jalankan ulang.');
    process.exit(1);
  }

  if (!isMidtransConfigured()) {
    console.warn(
      '[config] MIDTRANS_SERVER_KEY belum valid. Pembuatan pembayaran gateway akan ditolak (503). Tidak ada fallback token palsu.'
    );
  }
  if (!isMailConfigured()) {
    console.warn('[config] SMTP belum diisi. Email verifikasi/reset/notifikasi tidak akan terkirim.');
  }
};

const getMidtransServerKey = () => (process.env.MIDTRANS_SERVER_KEY || '').trim();
const getMidtransClientKey = () => (process.env.MIDTRANS_CLIENT_KEY || '').trim();

const isMidtransConfigured = () => {
  const key = getMidtransServerKey();
  if (!key || key.length < 24) return false;
  if (/YOUR|PLACEHOLDER|XXX/i.test(key)) return false;
  return true;
};

const isMailConfigured = () =>
  Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.MAIL_FROM);

const getFrontendUrl = () => (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');

const getAllowedOrigins = () =>
  [process.env.FRONTEND_URL, process.env.ADMIN_URL, 'http://localhost:3000', 'http://localhost:3001', 'http://127.0.0.1:3000', 'http://127.0.0.1:3001']
    .filter(Boolean)
    .map((o) => o.replace(/\/+$/, ''));

module.exports = {
  assertConfig,
  getJwtSecret,
  getMidtransServerKey,
  getMidtransClientKey,
  isMidtransConfigured,
  isMailConfigured,
  getFrontendUrl,
  getAllowedOrigins,
  MIN_JWT_SECRET_LENGTH
};
