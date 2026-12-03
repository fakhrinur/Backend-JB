const prisma = require('./prisma');
const { n } = require('./shape');

const INSUFFICIENT = () =>
  Object.assign(new Error('Saldo wallet tidak cukup'), { code: 'INSUFFICIENT_BALANCE' });
const NO_WALLET = () => Object.assign(new Error('Wallet tidak ditemukan'), { code: 'NO_WALLET' });

/**
 * Potong saldo secara atomik: satu query UPDATE ... WHERE balance >= amount.
 * Tidak boleh pola baca -> hitung -> tulis.
 */
const debitWallet = async (tx, { userId, walletId, amount, type, referenceType, referenceId, description }) => {
  const value = BigInt(amount);
  if (value <= 0n) throw new Error('Nominal debit harus lebih dari 0');

  const where = walletId ? { id: walletId } : { userId };
  const wallet = await tx.wallet.findUnique({ where });
  if (!wallet) throw NO_WALLET();

  const updated = await tx.wallet.updateMany({
    where: { id: wallet.id, balance: { gte: value } },
    data: { balance: { decrement: value } }
  });
  if (updated.count === 0) throw INSUFFICIENT();

  const after = await tx.wallet.findUnique({ where: { id: wallet.id } });
  const balanceAfter = after.balance;
  const balanceBefore = balanceAfter + value;

  const transaction = await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      type,
      amount: -value,
      balanceBefore,
      balanceAfter,
      referenceType: referenceType || null,
      referenceId: referenceId || null,
      description: description || null
    }
  });

  return { wallet: after, balanceBefore, balanceAfter, transaction };
};

/**
 * Tambah saldo secara atomik (increment). Caller wajib menjaga idempotensi
 * lewat status claim atau unique (referenceType, referenceId, type).
 */
const creditWallet = async (tx, { userId, walletId, amount, type, referenceType, referenceId, description }) => {
  const value = BigInt(amount);
  if (value <= 0n) throw new Error('Nominal kredit harus lebih dari 0');

  const where = walletId ? { id: walletId } : { userId };
  const wallet = await tx.wallet.findUnique({ where });
  if (!wallet) throw NO_WALLET();

  await tx.wallet.update({ where: { id: wallet.id }, data: { balance: { increment: value } } });

  const after = await tx.wallet.findUnique({ where: { id: wallet.id } });
  const balanceAfter = after.balance;
  const balanceBefore = balanceAfter - value;

  const transaction = await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      type,
      amount: value,
      balanceBefore,
      balanceAfter,
      referenceType: referenceType || null,
      referenceId: referenceId || null,
      description: description || null
    }
  });

  return { wallet: after, balanceBefore, balanceAfter, transaction };
};

/**
 * Refund order berbayar WALLET ke saldo user. Idempoten:
 * baris order dikunci (FOR UPDATE) agar dua request bersamaan tidak dobel kredit,
 * ditambah unique index wallet_transactions (referenceType, referenceId, type).
 * Return null kalau tidak ada yang perlu direfund.
 */
const refundOrderToWallet = async (tx, order) => {
  if (!order || !order.userId) return null;

  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${order.id} FOR UPDATE`;

  const existing = await tx.walletTransaction.findUnique({
    where: {
      referenceType_referenceId_type: {
        referenceType: 'ORDER',
        referenceId: order.id,
        type: 'REFUND'
      }
    }
  });
  if (existing) return null;

  const walletPayment = (order.payments || []).find((p) => p.provider === 'WALLET' && p.status === 'SUCCESS');
  if (!walletPayment) return null;

  const result = await creditWallet(tx, {
    userId: order.userId,
    amount: walletPayment.amount,
    type: 'REFUND',
    referenceType: 'ORDER',
    referenceId: order.id,
    description: `Refund pesanan ${order.invoiceNumber}`
  });

  await tx.payment.update({ where: { id: walletPayment.id }, data: { status: 'REFUNDED' } });

  return { ...result, amount: n(walletPayment.amount) };
};

const getWalletBalance = async (userId, db = prisma) => {
  const wallet = await db.wallet.findUnique({ where: { userId } });
  return wallet ? n(wallet.balance) : null;
};

module.exports = { debitWallet, creditWallet, refundOrderToWallet, getWalletBalance };
