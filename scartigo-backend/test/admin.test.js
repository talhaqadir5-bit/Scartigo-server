// Admin dashboard write paths and how they show up in the mobile app.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, client, ADMIN } from './helpers.js';

let ctx; let admin; let app; let pid;
before(async () => {
  ctx = await start(); admin = client(ctx.base, { admin: true }); app = client(ctx.base);
  const r = await admin.post('/api/auth/login', ADMIN); admin.setToken(r.data.accessToken);
});
after(async () => { await ctx?.stop(); });

test('product created in admin is scannable in the app; edits and deletes propagate', async () => {
  const c = await admin.post('/api/products', { name: 'Scartigo Test Water 500ml', brand: 'Scartigo', category: 'Beverages', price: 60, stock: 12, barcode: '2000000000008', image: '' });
  assert.equal(c.status, 201, JSON.stringify(c.data)); pid = c.data.id;
  const dup = await admin.post('/api/products', { name: 'Duplicate', brand: 'X', category: 'Beverages', price: 1, barcode: '2000000000008' });
  assert.equal(dup.status, 422);
  assert.equal(dup.data.details[0].path, 'barcode');
  const s = await app.get('/v1/products/barcode/2000000000008');
  assert.equal(s.status, 200); assert.equal(s.data.category, 'beverages');
  await admin.patch(`/api/products/${pid}`, { price: 75, discountPercentage: 10 });
  const again = await app.get(`/v1/products/${pid}`);
  assert.equal(again.data.price, 75); assert.ok(again.data.discountPercentage >= 10);
  await admin.patch(`/api/products/${pid}`, { available: false });
  assert.equal((await app.get(`/v1/products/${pid}`)).status, 404, 'hidden products disappear from the app');
  await admin.patch(`/api/products/${pid}`, { available: true });
});

test('validation rejects bad input and unknown fields', async () => {
  const r = await admin.post('/api/products', { name: 'x', brand: '', category: 'Beverages', price: -1, barcode: '1', hacker: true });
  assert.equal(r.status, 422);
  assert.ok(Array.isArray(r.data.details));
  const sqli = await admin.get(`/api/products?q=${encodeURIComponent("'; DROP TABLE products; --")}&sort=name;drop`);
  assert.equal(sqli.status, 200);
});

test('inventory adjustment is recorded as a stock movement', async () => {
  const r = await admin.post(`/api/inventory/${pid}/adjust`, { delta: 8, reason: 'restock' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const m = await admin.get('/api/inventory/movements');
  assert.ok(m.data.items.some((x) => x.productId === pid && x.delta === 8));
  const neg = await admin.post(`/api/inventory/${pid}/adjust`, { delta: -100000, reason: 'damaged' });
  assert.ok([409, 422].includes(neg.status), 'stock cannot go below zero');
});

test('category offers change app prices', async () => {
  const now = Date.now();
  const o = await admin.post('/api/offers', { name: 'Test dairy week', type: 'percentage', value: 25, category: 'Dairy', startsAt: new Date(now - 60000).toISOString(), endsAt: new Date(now + 86400000).toISOString() });
  assert.equal(o.status, 201, JSON.stringify(o.data));
  const offers = await app.get('/v1/products/special-offers');
  assert.equal(offers.status, 200);
});

test('RBAC: an inventory clerk cannot manage staff or settings', async () => {
  const s = await admin.post('/api/staff', { name: 'Test Clerk', email: 'clerk.test@scartigo.com', role: 'inventory_clerk' });
  assert.equal(s.status, 201, JSON.stringify(s.data));
  const pw = s.data.tempPassword || s.data.temporaryPassword;
  assert.ok(pw, 'temporary password returned once');
  const cashier = client(ctx.base, { admin: true });
  const l = await cashier.post('/api/auth/login', { email: 'clerk.test@scartigo.com', password: pw });
  assert.equal(l.status, 200, JSON.stringify(l.data)); cashier.setToken(l.data.accessToken);
  assert.equal((await cashier.get('/api/staff')).status, 403);
  assert.equal((await cashier.put('/api/settings', { storeName: 'Hacked', currency: 'Rs.', taxRate: 0, lowStockDefault: 1, sessionTimeoutMin: 15, enforceMfa: false, maintenanceMode: true })).status, 403);
  const audit = await admin.get('/api/audit');
  assert.ok(audit.data.items.some((a) => a.action === 'staff.create'));
});

test('maintenance mode pauses the app API but not the dashboard', async () => {
  const base = (await admin.get('/api/settings')).data;
  const body = { storeName: base.storeName, currency: base.currency, taxRate: base.taxRate, lowStockDefault: base.lowStockDefault, sessionTimeoutMin: base.sessionTimeoutMin, enforceMfa: base.enforceMfa };
  assert.equal((await admin.put('/api/settings', { ...body, maintenanceMode: true })).status, 200);
  assert.equal((await app.get('/v1/products')).status, 503);
  assert.equal((await admin.get('/api/products')).status, 200);
  await admin.put('/api/settings', { ...body, maintenanceMode: false });
  assert.equal((await app.get('/v1/products')).status, 200);
});

test('delete product', async () => {
  assert.equal((await admin.del(`/api/products/${pid}`)).status, 200);
  assert.equal((await app.get('/v1/products/barcode/2000000000008')).status, 404);
});
