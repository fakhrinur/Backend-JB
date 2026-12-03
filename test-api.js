const BASE = 'http://localhost:5000/api';

const j = async (res) => {
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text.slice(0, 300) };
  }
};

const req = (path, opts = {}) =>
  fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  }).then(j);

const run = async () => {
  const out = [];

  const games = await req('/games');
  out.push(['GET /games', games.status, games.body.map ? games.body.map((g) => `${g.name}:${g.products.length}`) : games.body]);

  const adminLogin = await req('/auth/login', { method: 'POST', body: JSON.stringify({ email: 'admin@elfesera.com', password: 'admin123' }) });
  out.push(['admin login', adminLogin.status, adminLogin.body.user?.role]);
  const adminToken = adminLogin.body.token;

  const userLogin = await req('/auth/login', { method: 'POST', body: JSON.stringify({ email: 'user@elfesera.com', password: 'user123' }) });
  out.push(['user login', userLogin.status, userLogin.body.user?.wallet]);
  const userToken = userLogin.body.token;

  const stats = await req('/admin/stats', { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['admin stats', stats.status, stats.body]);

  const product = games.body[0].products[0];

  const walletOrder = await req('/orders', {
    method: 'POST',
    headers: { Authorization: `Bearer ${userToken}` },
    body: JSON.stringify({ productId: product.id, gameUserId: 'elfesera_player', paymentMethod: 'WALLET' })
  });
  out.push(['wallet order', walletOrder.status, { invoice: walletOrder.body.invoiceNumber, status: walletOrder.body.status, total: walletOrder.body.total }]);

  const wallet = await req('/wallet', { headers: { Authorization: `Bearer ${userToken}` } });
  out.push(['wallet after order', wallet.status, wallet.body]);

  const walletTx = await req('/wallet/transactions', { headers: { Authorization: `Bearer ${userToken}` } });
  out.push(['wallet tx count', walletTx.status, walletTx.body.length]);

  const gatewayOrder = await req('/orders', {
    method: 'POST',
    body: JSON.stringify({ productId: product.id, gameUserId: 'guest_player', email: 'guest@mail.com', paymentMethod: 'GATEWAY' })
  });
  out.push(['gateway order', gatewayOrder.status, { invoice: gatewayOrder.body.invoiceNumber, status: gatewayOrder.body.status, snap: gatewayOrder.body.snapToken }]);

  const notif = {
    order_id: gatewayOrder.body.invoiceNumber,
    status_code: '200',
    gross_amount: `${gatewayOrder.body.total}.00`,
    transaction_status: 'settlement',
    payment_type: 'qris',
    signature_key: 'dev'
  };
  const hook1 = await req('/webhook/midtrans', { method: 'POST', body: JSON.stringify(notif) });
  const hook2 = await req('/webhook/midtrans', { method: 'POST', body: JSON.stringify(notif) });
  out.push(['webhook x2', hook1.status, hook1.body, hook2.body]);

  const paidOrder = await req(`/orders/${gatewayOrder.body.invoiceNumber}`);
  out.push(['order after webhook', paidOrder.status, paidOrder.body.status]);

  const topup = await req('/wallet/topup', {
    method: 'POST',
    headers: { Authorization: `Bearer ${userToken}` },
    body: JSON.stringify({ amount: 25000 })
  });
  out.push(['topup create', topup.status, { ref: topup.body.reference, status: topup.body.status }]);

  const topupNotif = {
    order_id: topup.body.reference,
    status_code: '200',
    gross_amount: '25000.00',
    transaction_status: 'settlement',
    payment_type: 'qris',
    signature_key: 'dev'
  };
  const tHook1 = await req('/webhook/midtrans', { method: 'POST', body: JSON.stringify(topupNotif) });
  const tHook2 = await req('/webhook/midtrans', { method: 'POST', body: JSON.stringify(topupNotif) });
  const wallet2 = await req('/wallet', { headers: { Authorization: `Bearer ${userToken}` } });
  out.push(['topup webhook x2 (idempotent)', tHook1.status, tHook2.status, 'balance:', wallet2.body.balance]);

  const autoProduct = await req('/admin/products', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ categoryId: games.body[0].id, name: 'Test Auto 100', nominal: '100', pricingMode: 'AUTOMATIC', costPrice: 40000, marginPercent: 25 })
  });
  out.push(['auto pricing 40000 x 1.25', autoProduct.status, autoProduct.body.price]);

  const hist = await req(`/admin/products/${autoProduct.body.id}/price-histories`, { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['price history', hist.status, hist.body.map((h) => `${h.oldPrice}->${h.newPrice}`)]);

  const adjust = await req(`/admin/users/${userLogin.body.user.id}/wallet/adjust`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ amount: -5000, reason: 'Koreksi saldo demo' })
  });
  out.push(['wallet adjust', adjust.status, adjust.body.balance]);

  const orders = await req('/admin/orders', { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['admin orders', orders.status, orders.body.length]);

  const statusUpd = await req(`/admin/orders/${orders.body[0].id}/status`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: 'PROCESSING' })
  });
  out.push(['order status update', statusUpd.status, statusUpd.body.status]);

  const payments = await req('/admin/payments', { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['admin payments', payments.status, payments.body.length]);

  const topups = await req('/admin/topups', { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['admin topups', topups.status, topups.body.length]);

  const report = await req('/admin/reports', { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['report', report.status, { orders: report.body.totalOrders, revenue: report.body.totalRevenue, daily: report.body.daily?.length }]);

  const audit = await req('/admin/audit-logs', { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['audit logs', audit.status, audit.body.length, audit.body[0]?.action]);

  const users = await req('/admin/users', { headers: { Authorization: `Bearer ${adminToken}` } });
  out.push(['admin users', users.status, users.body.map((u) => `${u.email}:${u.role}`)]);

  const noAuth = await req('/admin/stats');
  out.push(['admin without token', noAuth.status]);

  console.log(JSON.stringify(out, null, 2));
};

run().catch((e) => console.error('FATAL', e));
