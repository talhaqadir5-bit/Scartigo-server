// Mobile app: checkout, payments, order history, receipts, Scart AI chat.
import { Router } from 'express';
import { z } from 'zod';
import { perMinute } from '../../middleware/rateLimit.js';
import { config } from '../../config.js';
import { one, many, query, tx } from '../../db/pool.js';
import { requireCustomer } from '../../middleware/customerAuth.js';
import { HttpError, validate, isUuid } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { createPendingOrder, markPaid, markFailed, appOrders, priceCart, paymentFor, settleCapturedPayment } from '../../services/orders.js';
import { activeProvider, providerFor } from '../../services/payments/index.js';
import { respond, feedback } from '../../services/chatbot.js';

const router = Router();
const perMin = (limit) => perMinute(limit);

const itemsSchema = z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(99) }).strict()).min(1).max(100);

// Price check before paying: returns the authoritative totals for the cart.
router.post('/checkout/quote', requireCustomer, perMin(60), async (req, res) => {
  const { items } = validate(z.object({ items: itemsSchema }).strict(), req.body);
  const q = await priceCart({ many, one, query }, items);
  res.json({ subtotal: q.subtotal, discount: q.discount, tax: q.tax, total: q.total, problems: q.problems,
    lines: q.lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, unitPrice: Number(l.product.price), discountPercentage: l.pct, lineTotal: l.net })) });
});

// Checkout = create order (stock reserved) + charge through the payment provider, in one call.
// Requires an Idempotency-Key header so a retried request (bad network) can never charge twice.
const checkoutSchema = z.object({
  items: itemsSchema,
  paymentMethod: z.enum(['card', 'bank', 'digital_wallet', 'counter']),
  expectedTotal: z.number().min(0).max(10_000_000).optional(),
  card: z.object({
    holderName: z.string().trim().min(2).max(80),
    last4: z.string().regex(/^\d{4}$/),
    expiry: z.string().regex(/^(0[1-9]|1[0-2])\/\d{2}$/, 'Use MM/YY'),
    bin: z.string().regex(/^\d{6}$/).optional(),
  }).strict().optional(),
  stripePaymentMethodId: z.string().regex(/^pm_[A-Za-z0-9_]+$/).optional(),
}).strict();

router.post('/checkout', requireCustomer, perMin(15), async (req, res) => {
  const d = validate(checkoutSchema, req.body);
  const key = req.get('idempotency-key');
  if (!key || !/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new HttpError(400, 'Missing Idempotency-Key header.');
  const provider = d.paymentMethod === 'counter' ? 'counter' : activeProvider();
  if (d.paymentMethod === 'card' && provider === 'sandbox' && !d.card) throw new HttpError(422, 'Enter your card details.', [{ path: 'card', message: 'Required' }]);

  const created = await createPendingOrder({ customer: req.customer, items: d.items, method: d.paymentMethod, provider, idempotencyKey: key, expectedTotal: d.expectedTotal });
  let order = await one('SELECT * FROM orders WHERE id = $1', [created.orderId]);

  if (!created.replay && order.status === 'pending') {
    if (provider === 'counter') {
      // shopper pays at the express counter; a cashier completes it in the admin dashboard
      await query(`UPDATE payments SET status = 'pending' WHERE order_id = $1`, [order.id]);
    } else {
      const result = await providerFor(provider).charge({ order, method: d.paymentMethod, card: d.card, stripePaymentMethodId: d.stripePaymentMethodId, customer: req.customer });
      if (result.providerRef) await query('UPDATE payments SET provider_ref = $2 WHERE order_id = $1', [order.id, result.providerRef]);
      if (result.status === 'succeeded') {
        await markPaid(order.id, { providerRef: result.providerRef, cardBrand: result.cardBrand, cardLast4: result.last4 || d.card?.last4, method: d.paymentMethod });
      } else if (result.status === 'failed') {
        await markFailed(order.id, result.failureReason);
        await audit(req, 'payment.failed', order.order_no, { reason: result.failureReason });
      } else {
        await query(`UPDATE payments SET status = 'requires_action' WHERE order_id = $1`, [order.id]);
        res.status(202);
        res.locals.nextAction = { type: 'authenticate', clientSecret: result.clientSecret };
      }
    }
    order = await one('SELECT * FROM orders WHERE id = $1', [order.id]);
  }
  const pay = await paymentFor(order.id);
  // retried checkout (same Idempotency-Key) while the bank still wants 3-D Secure: hand the app the challenge again
  if (created.replay && pay?.status === 'requires_action' && pay.provider === 'stripe' && pay.provider_ref && order.status === 'pending') {
    const pi = await providerFor('stripe').retrieve(pay.provider_ref).catch(() => null);
    if (pi?.clientSecret) { res.status(202); res.locals.nextAction = { type: 'authenticate', clientSecret: pi.clientSecret }; }
  }
  const [appOrder] = await appOrders('o.id = $1', [order.id]);
  const success = order.payment_status === 'paid' || (provider === 'counter' && order.status === 'pending');
  res.json({
    success,
    status: order.payment_status === 'paid' ? 'paid' : pay?.status === 'requires_action' ? 'requires_action' : order.payment_status,
    transactionId: pay?.transaction_id || '',
    paidAt: order.payment_status === 'paid' ? order.updated_at : null,
    errorMessage: success ? undefined : pay?.failure_reason || 'Payment failed. Please try again.',
    nextAction: res.locals.nextAction,
    order: appOrder,
  });
});

// After 3-D Secure on the device, the app asks the server to re-check the payment with the provider.
router.post('/payments/:orderId/confirm', requireCustomer, perMin(20), async (req, res) => {
  const o = await one('SELECT * FROM orders WHERE (id::text = $1 OR order_no = $1) AND customer_id = $2', [req.params.orderId, req.customer.id]);
  if (!o) throw new HttpError(404, 'Order not found.');
  const pay = await paymentFor(o.id);
  if (o.payment_status === 'pending' && o.status === 'pending' && pay?.provider === 'stripe' && pay.provider_ref) {
    let pi;
    try { pi = await providerFor('stripe').retrieve(pay.provider_ref); } catch (e) {
      console.error('[stripe] retrieve failed', e.message);
      throw new HttpError(502, 'We could not reach the payment provider. Please try again.');
    }
    if (pi.status === 'succeeded') {
      // the amount Stripe actually collected must match the order total (in paisa)
      if (pi.amountReceived !== Math.round(Number(o.total) * 100) || pi.currency !== config.currency.toLowerCase()) {
        await audit(req, 'payment.amount_mismatch', o.order_no, { expected: Number(o.total), received: pi.amountReceived / 100 });
        throw new HttpError(409, 'The payment amount does not match this order. Please contact the store.', undefined, 'AMOUNT_MISMATCH');
      }
      await settleCapturedPayment(o.id, { providerRef: pay.provider_ref, cardBrand: pi.cardBrand, cardLast4: pi.last4, method: 'card' });
    } else if (['canceled', 'requires_payment_method'].includes(pi.status)) {
      await markFailed(o.id, pi.failureReason || 'Card authentication failed.');
    }
  }
  const [appOrder] = await appOrders('o.id = $1', [o.id]);
  const after = await paymentFor(o.id);
  res.json({ success: appOrder.paymentStatus === 'completed', order: appOrder,
    errorMessage: appOrder.paymentStatus === 'completed' ? undefined : after?.failure_reason || 'The payment is not complete yet.' });
});

router.get('/orders', requireCustomer, async (req, res) => {
  // pending "pay at counter" orders are shown too; abandoned failed attempts are not
  res.json(await appOrders(`o.customer_id = $1 AND (o.payment_status IN ('paid','refunded') OR (o.status = 'pending' AND o.created_at > now() - interval '1 day'))`, [req.customer.id]));
});
router.get('/orders/:id', requireCustomer, async (req, res) => {
  const [o] = await appOrders('o.customer_id = $1 AND (o.order_no = $2 OR o.id::text = $2)', [req.customer.id, String(req.params.id).slice(0, 64)]);
  if (!o) throw new HttpError(404, 'Order not found.');
  res.json(o);
});

// ---------------- Scart AI chat ----------------
const chatSchema = z.object({
  message: z.string().trim().min(1).max(500),
  chatId: z.string().uuid().optional(),
  productId: z.string().max(64).optional(),
  orderId: z.string().max(64).optional(),
}).strict();
router.post('/chat', requireCustomer, perMin(20), async (req, res) => {
  const d = validate(chatSchema, req.body);
  res.json(await respond({ customer: req.customer, message: d.message, chatId: d.chatId, productId: d.productId && isUuid(d.productId) ? d.productId : undefined, orderNo: d.orderId }));
});
router.post('/chat/:id/feedback', requireCustomer, async (req, res) => {
  const { helpful } = validate(z.object({ helpful: z.boolean() }).strict(), req.body);
  if (!isUuid(req.params.id) || !(await feedback(req.customer.id, req.params.id, helpful))) throw new HttpError(404, 'Conversation not found.');
  res.json({ ok: true });
});

export default router;

// ---------------- Stripe webhook (mounted with a raw body parser in app.js) ----------------
export async function stripeWebhook(req, res) {
  if (activeProvider() !== 'stripe') return res.status(404).json({ error: 'Not found.' });
  let event;
  try {
    event = providerFor('stripe').verifyWebhook(req.body, req.get('stripe-signature'));
  } catch {
    return res.status(400).json({ error: 'Invalid signature.' });
  }
  const fresh = await tx(async (c) => (await c.query('INSERT INTO payment_webhook_events (id, provider, type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [event.id, 'stripe', event.type])).rowCount);
  if (!fresh) return res.json({ received: true, duplicate: true });          // replayed delivery
  try {
    await handleStripeEvent(event);
  } catch (e) {
    // forget the event so Stripe's automatic retry is processed instead of being ignored as a duplicate
    await query('DELETE FROM payment_webhook_events WHERE id = $1', [event.id]).catch(() => {});
    console.error('[stripe] webhook processing failed', event.id, e.message);
    return res.status(500).json({ error: 'Webhook processing failed.' });
  }
  res.json({ received: true });
}

async function handleStripeEvent(event) {
  const pi = event.data?.object;
  const pay = pi?.id ? await one(`SELECT * FROM payments WHERE provider = 'stripe' AND provider_ref = $1`, [pi.id]) : null;
  if (pay) {
    if (event.type === 'payment_intent.succeeded' && Math.round(Number(pay.amount) * 100) === pi.amount_received && pi.currency === config.currency.toLowerCase()) {
      const card = await providerFor('stripe').retrieve(pi.id).catch(() => null);   // brand + last 4 for the receipt
      await settleCapturedPayment(pay.order_id, { providerRef: pi.id, cardBrand: card?.cardBrand, cardLast4: card?.last4, method: 'card' });
    } else if (event.type === 'payment_intent.succeeded') {
      console.error('[stripe] webhook amount/currency mismatch for', pi.id);
    }
    if (event.type === 'payment_intent.payment_failed' || event.type === 'payment_intent.canceled')
      await markFailed(pay.order_id, pi.last_payment_error?.message || 'Payment failed.');
  }
}
