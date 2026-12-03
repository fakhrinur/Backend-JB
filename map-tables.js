const fs = require('fs');
const p = 'prisma/schema.prisma';
let s = fs.readFileSync(p, 'utf8');
const maps = {
  User: 'users',
  Category: 'categories',
  Product: 'products',
  ProductPriceHistory: 'product_price_histories',
  Wallet: 'wallets',
  WalletTransaction: 'wallet_transactions',
  Order: 'orders',
  OrderItem: 'order_items',
  Payment: 'payments',
  Topup: 'topups',
  AuditLog: 'audit_logs'
};
for (const [model, table] of Object.entries(maps)) {
  const re = new RegExp('model ' + model + ' \\{[\\s\\S]*?\\n\\}', 'm');
  s = s.replace(re, (block) => {
    if (block.includes('@@map(')) return block;
    return block.replace(/\n\}$/, '\n  @@map("' + table + '")\n}');
  });
}
fs.writeFileSync(p, s);
console.log('mapped tables to snake_case');
