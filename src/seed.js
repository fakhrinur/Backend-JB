const { PrismaClient, Role } = require('@prisma/client');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const prisma = new PrismaClient();

const PASSWORD_MIN = 12;

async function wipe() {
  await prisma.auditLog.deleteMany();
  await prisma.userToken.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.topup.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.productPriceHistory.deleteMany();
  await prisma.product.deleteMany();
  await prisma.category.deleteMany();
  await prisma.wallet.deleteMany();
  await prisma.user.deleteMany();
}

async function createAdminFromEnv() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  const name = (process.env.ADMIN_NAME || 'Super Admin').trim();

  if (!email && !password) {
    console.log('ADMIN_EMAIL/ADMIN_PASSWORD kosong: tidak ada admin yang dibuat.');
    return null;
  }
  if (!email || !password) throw new Error('ADMIN_EMAIL dan ADMIN_PASSWORD harus diisi bersamaan');
  if (password.length < PASSWORD_MIN) throw new Error(`ADMIN_PASSWORD minimal ${PASSWORD_MIN} karakter`);
  if (/admin123|password|12345678/i.test(password)) throw new Error('ADMIN_PASSWORD terlalu lemah');

  const hashed = await bcrypt.hash(password, 12);
  const admin = await prisma.user.create({
    data: { email, name, password: hashed, role: Role.ADMIN, emailVerifiedAt: new Date() }
  });
  console.log(`Admin dibuat: ${admin.email}`);
  return admin;
}

async function createDemo() {
  const buyerPassword = await bcrypt.hash('user12345', 12);

  const buyer = await prisma.user.create({
    data: {
      email: 'user@elfesera.com',
      name: 'Demo Buyer',
      password: buyerPassword,
      role: Role.USER,
      emailVerifiedAt: new Date(),
      wallet: { create: { balance: 50000n } }
    },
    include: { wallet: true }
  });

  const roblox = await prisma.category.create({
    data: {
      name: 'Roblox',
      slug: 'roblox',
      label: 'Roblox Digital Item',
      image: 'https://images.unsplash.com/photo-1614680376593-902f74cf0d41?w=500',
      description: 'Top up Robux Roblox murah, cepat, dan aman. Cukup masukkan username Roblox kamu.',
      requiresServerId: false,
      sortOrder: 1
    }
  });

  const items = [
    { name: '80 Robux', nominal: '80', price: 15000, cost: 11000, margin: 36, sku: 'RBX-80' },
    { name: '400 Robux', nominal: '400', price: 70000, cost: 55000, margin: 27, sku: 'RBX-400' },
    { name: '800 Robux', nominal: '800', price: 140000, cost: 110000, margin: 27, sku: 'RBX-800' },
    { name: '1.700 Robux', nominal: '1700', price: 280000, cost: 225000, margin: 24, sku: 'RBX-1700' },
    { name: '4.500 Robux', nominal: '4500', price: 700000, cost: 560000, margin: 25, sku: 'RBX-4500' },
    { name: '10.000 Robux', nominal: '10000', price: 1500000, cost: 1200000, margin: 25, sku: 'RBX-10000' }
  ];

  const created = [];
  for (const it of items) {
    const p = await prisma.product.create({
      data: {
        categoryId: roblox.id,
        name: it.name,
        nominal: it.nominal,
        sku: it.sku,
        price: BigInt(it.price),
        costPrice: BigInt(it.cost),
        marginPercent: it.margin,
        pricingMode: 'MANUAL',
        description: `Top up ${it.name} Roblox`,
        priceHistories: { create: { oldPrice: null, newPrice: BigInt(it.price), reason: 'Harga awal' } }
      }
    });
    created.push(p);
  }

  const demoProduct = created[1];
  const now = new Date();
  const order = await prisma.order.create({
    data: {
      invoiceNumber: 'INV-DEMO-0001',
      userId: buyer.id,
      categoryId: roblox.id,
      status: 'COMPLETED',
      subtotal: demoProduct.price,
      discount: 0n,
      total: demoProduct.price,
      contactEmail: buyer.email,
      contactPhone: '081234567890',
      gameUserId: 'elfesera_player',
      paidAt: now,
      processedAt: now,
      completedAt: now,
      items: {
        create: [
          {
            productId: demoProduct.id,
            productName: demoProduct.name,
            productNominal: demoProduct.nominal,
            unitPrice: demoProduct.price,
            quantity: 1,
            subtotal: demoProduct.price
          }
        ]
      },
      payments: {
        create: [
          {
            provider: 'MIDTRANS',
            providerRef: 'INV-DEMO-0001',
            idempotencyKey: 'INV-DEMO-0001',
            status: 'SUCCESS',
            method: 'bank_transfer',
            amount: demoProduct.price,
            paidAt: now
          }
        ]
      }
    }
  });

  const topup = await prisma.topup.create({
    data: {
      userId: buyer.id,
      walletId: buyer.wallet.id,
      reference: 'TOPUP-DEMO-0001',
      idempotencyKey: 'TOPUP-DEMO-0001',
      provider: 'MIDTRANS',
      amount: 50000n,
      status: 'SUCCESS',
      paidAt: now
    }
  });

  await prisma.walletTransaction.create({
    data: {
      walletId: buyer.wallet.id,
      type: 'TOPUP',
      amount: 50000n,
      balanceBefore: 0n,
      balanceAfter: 50000n,
      referenceType: 'TOPUP',
      referenceId: topup.id,
      description: 'Top up saldo TOPUP-DEMO-0001'
    }
  });

  await prisma.auditLog.create({
    data: {
      userId: buyer.id,
      action: 'ORDER_STATUS_UPDATE',
      entity: 'Order',
      entityId: order.id,
      before: { status: 'PROCESSING' },
      after: { status: 'COMPLETED' }
    }
  });

  console.log('Data demo dibuat (user@elfesera.com / user12345).');
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Seed tidak boleh dijalankan di production.');
  }

  await wipe();
  await createAdminFromEnv();
  if (process.env.SEED_DEMO === 'true') await createDemo();

  console.log('Seed selesai.');
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
