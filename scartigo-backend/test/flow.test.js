// End-to-end: the mobile app and the admin dashboard working on the same database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, client, ADMIN } from './helpers.js';

let ctx; let app; let admin; let products;
before(async () => { ctx = await start(); app = client(ctx.base); admin = client(ctx.base, { admin: true }); });
after(async () => { await ctx?.stop(); });

const shopper = { name: 'Test Shopper', email: `shopper${Date.now()}@example.com`, password: 'Shopping2026x', phone: '+923001234567' };

test('health', async () => {
  const r = await app.get('/health');
  assert.equal(r.status, 200);
  assert.ok(r.headers.get('x-content-type-options'));
});

test('admin login sets an httpOnly refresh cookie and returns permissions', async () => {
  const bad = await admin.post('/api/auth/login', { email: ADMIN.email, password: 'wrong-password' });
  assert.equal(bad.status, 401);
  const r = await admin.post('/api/auth/login', ADMIN);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.accessToken);
  assert.ok(r.data.permissions.includes('products:write'));
  admin.setToken(r.data.accessToken);
  const ref = await admin.post('/api/auth/refresh');
  assert.equal(ref.status, 200);
  admin.setToken(ref.data.accessToken);
});

test('admin endpoints refuse missing token and cross-site requests', async () => {
  const anon = client(ctx.base);
  assert.equal((await anon.get('/api/products')).status, 401);
  const r = await fetch(ctx.base + '/api/auth/refresh', { method: 'POST', headers: { origin: 'https://evil.example', 'x-requested-with': 'scartigo-admin', cookie: admin.cookie } });
  assert.equal(r.status, 403);
});

test('catalogue is shared: app reads what admin sees', async () => {
  const a = await admin.get('/api/products?limit=5');
  assert.equal(a.status, 200);
  assert.ok(a.data.total > 1000, 'real catalogue loaded');
  const cats = await app.get('/v1/categories');
  assert.ok(cats.data.length >= 8);
  const p = await app.get('/v1/products?category=dairy');
  assert.equal(p.status, 200);
  products = (Array.isArray(p.data) ? p.data : p.data.items).filter((x) => x.stockQuantity > 5);
  assert.ok(products.length > 3);
  assert.match(products[0].barcode, /^\d{8,14}$/);
});

test('shopper registers, gets tokens, refresh rotates', async () => {
  const weak = await app.post('/v1/auth/register', { ...shopper, password: 'password' });
  assert.equal(weak.status, 422);
  const r = await app.post('/v1/auth/register', shopper);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  app.setToken(r.data.accessToken);
  const rot = await app.post('/v1/auth/refresh', { refreshToken: r.data.refreshToken });
  assert.equal(rot.status, 200);
  const reuse = await app.post('/v1/auth/refresh', { refreshToken: r.data.refreshToken });
  assert.equal(reuse.status, 401, 'reused refresh token is rejected');
  const login = await app.post('/v1/auth/login', { email: shopper.email, password: shopper.password });
  assert.equal(login.status, 200);
  app.setToken(login.data.accessToken);
  assert.equal((await app.get('/v1/auth/me')).data.email, shopper.email);
});

test('barcode scanner finds a real product and logs the scan for admin analytics', async () => {
  const p = products[0];
  const r = await app.get(`/v1/products/barcode/${p.barcode}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.id, p.id);
  const s = await app.post('/v1/scan', { code: p.barcode });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const miss = await app.get('/v1/products/barcode/4006381333931');
  assert.equal(miss.status, 404);
  const bad = await app.get('/v1/products/barcode/abc');
  assert.ok([400, 404, 422].includes(bad.status));
  const scans = await admin.get(`/api/scans?q=${p.barcode}`);
  assert.ok(scans.data.total >= 1);
});

test('behaviour events feed recommendations', async () => {
  const ev = await app.post("/v1/events", { events: products.slice(0, 3).map((p) => ({ type: 'productViewed', productId: p.id })) });
  assert.ok([200, 202, 204].includes(ev.status), JSON.stringify(ev.data));
  const rec = await app.get('/v1/recommendations');
  assert.equal(rec.status, 200);
  const list = Array.isArray(rec.data) ? rec.data : rec.data.items || rec.data.products;
  assert.ok(list.length > 0);
});

let orderNo;
test('checkout: server reprices, idempotent, stock is decremented', async () => {
  const p = products[0]; const before = (await admin.get(`/api/products/${p.id}`)).data.stock;
  const body = { items: [{ productId: p.id, quantity: 2 }], paymentMethod: 'card', card: { holderName: 'Test Shopper', last4: '4242', expiry: '12/30' } };
  const noKey = await app.post('/v1/checkout', body);
  assert.equal(noKey.status, 400);
  const key = { 'idempotency-key': `test-${Date.now()}` };
  const r = await app.post('/v1/checkout', body, key);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.success, true);
  assert.equal(r.data.order.paymentStatus, 'completed');
  orderNo = r.data.order.id;
  const again = await app.post('/v1/checkout', body, key);
  assert.equal(again.data.order.id, orderNo, 'retry returns the same order, not a second charge');
  const after = (await admin.get(`/api/products/${p.id}`)).data.stock;
  assert.equal(after, before - 2);
  const mine = await app.get('/v1/orders');
  assert.ok(mine.data.some((o) => o.id === orderNo));
});

test('declined card fails cleanly and releases stock', async () => {
  const p = products[1]; const before = (await admin.get(`/api/products/${p.id}`)).data.stock;
  const r = await app.post('/v1/checkout', { items: [{ productId: p.id, quantity: 1 }], paymentMethod: 'card', card: { holderName: 'Test Shopper', last4: '0002', expiry: '12/30' } }, { 'idempotency-key': `decl-${Date.now()}` });
  assert.equal(r.data.success, false);
  assert.ok(r.data.errorMessage);
  assert.equal((await admin.get(`/api/products/${p.id}`)).data.stock, before);
});

test('stale client total is refused with PRICE_CHANGED', async () => {
  const r = await app.post('/v1/checkout', { items: [{ productId: products[2].id, quantity: 1 }], paymentMethod: 'counter', expectedTotal: 1 }, { 'idempotency-key': `price-${Date.now()}` });
  assert.equal(r.status, 409);
});

test('the order appears in the admin dashboard and can be refunded', async () => {
  const list = await admin.get(`/api/orders?q=${orderNo}`);
  assert.equal(list.status, 200);
  const o = list.data.items.find((x) => x.orderNo === orderNo);
  assert.ok(o, 'order visible to admin');
  const ref = await admin.post(`/api/orders/${o.id}/refund`, { reason: 'Customer returned item', restock: true });
  assert.equal(ref.status, 200, JSON.stringify(ref.data));
  const mine = await app.get(`/v1/orders/${orderNo}`);
  assert.equal(mine.data.paymentStatus, 'refunded');
});

test('admin notification reaches the app', async () => {
  const n = await admin.post('/api/notifications', { title: 'Weekend sale', message: '20% off dairy this weekend', type: 'offer', audience: 'all' });
  assert.equal(n.status, 201, JSON.stringify(n.data));
  const inbox = await app.get('/v1/notifications');
  const items = Array.isArray(inbox.data) ? inbox.data : inbox.data.items;
  assert.ok(items.some((x) => x.title === 'Weekend sale'));
});

test('chat answers from the catalogue without a Gemini key (fallback)', async () => {
  const r = await app.post('/v1/chat', { message: `Tell me about ${products[0].name}` });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.reply || r.data.message);
  const chats = await admin.get('/api/ai/chats');
  assert.ok(chats.data.total >= 1);
});

test('blocking a customer in admin signs them out of the app', async () => {
  const c = await admin.get(`/api/customers?q=${encodeURIComponent(shopper.email)}`);
  const id = c.data.items[0].id;
  assert.equal((await admin.patch(`/api/customers/${id}`, { status: 'blocked' })).status, 200);
  const r = await app.get('/v1/auth/me');
  assert.equal(r.status, 401);
  assert.equal((await app.post('/v1/auth/login', { email: shopper.email, password: shopper.password })).status, 403);
});

test('analytics and reports respond', async () => {
  assert.equal((await admin.get('/api/analytics/overview')).status, 200);
  const csv = await admin.get('/api/reports/sales');
  assert.ok([200, 404].includes(csv.status));
});
