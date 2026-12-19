// Stripe flow with a fake Stripe API: card charge, 3-D Secure, confirm, signed webhooks, late capture refund.
process.env.PAYMENT_PROVIDER = 'stripe';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake_for_tests';
process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake_for_tests';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
const { start, client } = await import('./helpers.js');
const { __setStripeClient } = await import('../src/services/payments/stripe.js');

// ---- fake Stripe: PaymentIntents live in memory ----
const intents = new Map(); const refunds = []; const cancels = [];
let nextOutcome = 'succeeded';
const refundsApi = { async create(p) { refunds.push(p.payment_intent); return { id: 're_1' }; } };
const card = { brand: 'visa', last4: '4242' };
const view = (pi) => ({ ...pi, payment_method: { id: pi.pm, card } });
__setStripeClient({
  paymentIntents: {
    async create(p, opts) {
      const existing = [...intents.values()].find((x) => x.idem === opts.idempotencyKey);
      if (existing) return view(existing);
      if (p.payment_method === 'pm_card_declined') {
        const e = new Error('Your card was declined.'); e.type = 'StripeCardError'; e.raw = {}; throw e;
      }
      const id = `pi_${intents.size + 1}`;
      const pi = { id, pm: p.payment_method, amount: p.amount, currency: p.currency, idem: opts.idempotencyKey, status: nextOutcome,
        amount_received: nextOutcome === 'succeeded' ? p.amount : 0, client_secret: `${id}_secret_x`, metadata: p.metadata };
      intents.set(id, pi);
      return view(pi);
    },
    async retrieve(id) { return view(intents.get(id)); },
    async cancel(id) { cancels.push(id); intents.get(id).status = 'canceled'; },
  },
  refunds: refundsApi,
  webhooks: new Stripe('sk_test_x').webhooks,
});

let ctx; let app; let product;
before(async () => {
  ctx = await start(); app = client(ctx.base);
  const r = await app.post('/v1/auth/register', { name: 'Stripe Shopper', email: `stripe${Date.now()}@example.com`, password: 'Stripe2026pay' });
  app.setToken(r.data.accessToken);
  product = (await app.get('/v1/products?category=snacks')).data.find((p) => p.stockQuantity > 10);
});
after(async () => { await ctx?.stop(); });

const checkout = (pm, key) => app.post('/v1/checkout', { items: [{ productId: product.id, quantity: 1 }], paymentMethod: 'card', stripePaymentMethodId: pm }, { 'idempotency-key': key });
const stock = async () => (await ctx.db.one('SELECT stock FROM products WHERE id = $1', [product.id])).stock;
const sign = (event) => {
  const payload = JSON.stringify(event);
  return { payload, header: Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test_secret' }) };
};
const webhook = (event, header) => fetch(`${ctx.base}/v1/payments/webhook/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: JSON.stringify(event) });

test('the app gets the publishable key, never the secret', async () => {
  const r = await app.get('/v1/config');
  assert.equal(r.data.payments.provider, 'stripe');
  assert.equal(r.data.payments.stripePublishableKey, 'pk_test_fake_for_tests');
  assert.ok(!JSON.stringify(r.data).includes('sk_test'));
});

test('card details without a Stripe payment method are refused', async () => {
  const r = await app.post('/v1/checkout', { items: [{ productId: product.id, quantity: 1 }], paymentMethod: 'card', card: { holderName: 'X Y', last4: '4242', expiry: '12/30' } }, { 'idempotency-key': `nopm-${Date.now()}` });
  assert.equal(r.data.success, false);
});

test('successful charge records brand and last 4 from Stripe', async () => {
  nextOutcome = 'succeeded';
  const r = await checkout('pm_card_visa', `ok-${Date.now()}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.success, true);
  const pay = await ctx.db.one(`SELECT p.* FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.order_no = $1`, [r.data.order.id]);
  assert.equal(pay.card_last4, '4242'); assert.equal(pay.card_brand, 'visa'); assert.equal(pay.provider, 'stripe');
});

test('declined card fails and releases stock', async () => {
  const before = await stock();
  const r = await checkout('pm_card_declined', `dec-${Date.now()}`);
  assert.equal(r.data.success, false);
  assert.match(r.data.errorMessage, /declined/);
  assert.equal(await stock(), before);
});

let pendingOrder; let pendingKey;
test('3-D Secure: requires_action returns the client secret, also on a retried request', async () => {
  nextOutcome = 'requires_action'; pendingKey = `3ds-${Date.now()}`;
  const r = await checkout('pm_card_3ds', pendingKey);
  assert.equal(r.status, 202);
  assert.equal(r.data.status, 'requires_action');
  assert.match(r.data.nextAction.clientSecret, /^pi_\d+_secret/);
  pendingOrder = r.data.order;
  const again = await checkout('pm_card_3ds_new', pendingKey);
  assert.equal(again.data.order.id, pendingOrder.id, 'same order, no second charge');
  assert.equal(again.data.nextAction?.clientSecret, r.data.nextAction.clientSecret);
});

test('confirm after authentication marks the order paid', async () => {
  const pi = [...intents.values()].find((x) => x.metadata.orderNo === pendingOrder.id);
  pi.status = 'succeeded'; pi.amount_received = pi.amount;
  const r = await app.post(`/v1/payments/${pendingOrder.id}/confirm`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.success, true);
  assert.equal(r.data.order.paymentStatus, 'completed');
});

test('confirm refuses when Stripe collected a different amount', async () => {
  nextOutcome = 'requires_action';
  const r = await checkout('pm_card_3ds', `amt-${Date.now()}`);
  const pi = [...intents.values()].find((x) => x.metadata.orderNo === r.data.order.id);
  pi.status = 'succeeded'; pi.amount_received = 100;
  const c = await app.post(`/v1/payments/${r.data.order.id}/confirm`, {});
  assert.equal(c.status, 409);
  assert.equal(c.data.code, 'AMOUNT_MISMATCH');
});

test('webhooks: bad signature rejected, valid one marks paid, replay ignored', async () => {
  nextOutcome = 'requires_action';
  const r = await checkout('pm_card_3ds', `wh-${Date.now()}`);
  const pi = [...intents.values()].find((x) => x.metadata.orderNo === r.data.order.id);
  pi.status = 'succeeded'; pi.amount_received = pi.amount;
  const event = { id: `evt_${Date.now()}`, type: 'payment_intent.succeeded', data: { object: { id: pi.id, amount_received: pi.amount, currency: pi.currency } } };
  assert.equal((await webhook(event, 't=1,v1=forged')).status, 400);
  const { header } = sign(event);
  const ok = await webhook(event, header);
  assert.equal(ok.status, 200);
  const dup = await (await webhook(event, header)).json();
  assert.equal(dup.duplicate, true);
  assert.equal((await app.get(`/v1/orders/${r.data.order.id}`)).data.paymentStatus, 'completed');
});

test('money captured after the order expired is refunded automatically', async () => {
  nextOutcome = 'requires_action';
  const r = await checkout('pm_card_3ds', `late-${Date.now()}`);
  const pi = [...intents.values()].find((x) => x.metadata.orderNo === r.data.order.id);
  await ctx.db.pool.query(`UPDATE orders SET status = 'cancelled', payment_status = 'failed' WHERE order_no = $1`, [r.data.order.id]);
  pi.status = 'succeeded'; pi.amount_received = pi.amount;
  const event = { id: `evt_late_${Date.now()}`, type: 'payment_intent.succeeded', data: { object: { id: pi.id, amount_received: pi.amount, currency: pi.currency } } };
  const res = await webhook(event, sign(event).header);
  assert.equal(res.status, 200);
  assert.ok(refunds.includes(pi.id));
});

test('a webhook that fails to process is retried, not dropped as a duplicate', async () => {
  nextOutcome = 'requires_action';
  const r = await checkout('pm_card_3ds', `retry-${Date.now()}`);
  const pi = [...intents.values()].find((x) => x.metadata.orderNo === r.data.order.id);
  await ctx.db.pool.query(`UPDATE orders SET status = 'cancelled', payment_status = 'failed' WHERE order_no = $1`, [r.data.order.id]);
  pi.status = 'succeeded'; pi.amount_received = pi.amount;
  const event = { id: `evt_retry_${Date.now()}`, type: 'payment_intent.succeeded', data: { object: { id: pi.id, amount_received: pi.amount, currency: pi.currency } } };
  const realCreate = refundsApi.create;
  refundsApi.create = async () => { throw new Error('Stripe unavailable'); };
  const first = await webhook(event, sign(event).header);
  refundsApi.create = realCreate;
  assert.equal(first.status, 500);
  const again = await webhook(event, sign(event).header);
  assert.equal(again.status, 200);
  assert.notEqual((await again.json()).duplicate, true, 'retry is processed');
  assert.ok(refunds.includes(pi.id));
});
