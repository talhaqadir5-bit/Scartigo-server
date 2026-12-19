// Order lifecycle shared by the mobile checkout, payment webhooks and the admin dashboard.
//   createPendingOrder -> (payment) -> markPaid | markFailed ;  paid -> refundOrder
// Stock is reserved (decremented under a row lock) when the order is created, so two shoppers can never
// buy the last unit at the same time; a failed/cancelled payment releases the reservation.
import crypto from 'node:crypto';
import { tx, one, many } from '../db/pool.js';
import { HttpError } from '../lib/http.js';
import { liveOffers, effectiveDiscount, lineFor, round2 } from '../lib/pricing.js';
import { getSettings } from '../lib/settings.js';

export const METHOD_LABELS = {
  card: 'Debit/Credit Card',
  bank: 'Bank Card',
  digital_wallet: 'Other Payment Method',
  counter: 'Pay at Counter',
};
export const newTransactionId = () => `TXN-SC-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

// Prices a cart from the database (client prices are never trusted). Optionally locks the rows.
export async function priceCart(c, items, { lock = false } = {}) {
  const merged = new Map();
  for (const it of items) merged.set(it.productId, (merged.get(it.productId) || 0) + it.quantity);
  const ids = [...merged.keys()];
  const rows = await c.many(
    `SELECT p.id, p.name, p.brand, p.barcode, p.image, p.price, p.discount_percentage, p.stock, p.available,
            c.name AS category_name, c.slug AS category_slug, c.active AS category_active
       FROM products p JOIN categories c ON c.id = p.category_id
      WHERE p.id = ANY($1::uuid[]) ORDER BY p.id ${lock ? 'FOR UPDATE OF p' : ''}`, [ids]);
  const offers = await liveOffers();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const problems = []; const lines = [];
  for (const [id, qty] of merged) {
    const p = byId.get(id);
    if (!p || !p.available || !p.category_active) { problems.push({ productId: id, message: `${p?.name || 'A product'} is no longer available` }); continue; }
    if (p.stock < qty) { problems.push({ productId: id, message: p.stock ? `Only ${p.stock} × ${p.name} left in stock` : `${p.name} is out of stock`, available: p.stock }); continue; }
    const pct = effectiveDiscount(p, offers);
    const l = lineFor(Number(p.price), pct, qty);
    lines.push({ product: p, quantity: qty, pct, ...l });
  }
  const subtotal = round2(lines.reduce((s, l) => s + l.gross, 0));
  const discount = round2(lines.reduce((s, l) => s + l.discount, 0));
  const net = round2(subtotal - discount);
  const st = await getSettings();
  const tax = round2((net * Number(st.tax_rate || 0)) / 100);
  return { lines, problems, subtotal, discount, net, tax, total: round2(net + tax) };
}

export async function createPendingOrder({ customer, items, method, provider, idempotencyKey, expectedTotal, terminalId }) {
  return tx(async (c) => {
    if (idempotencyKey) {
      const prev = await c.one('SELECT id FROM orders WHERE customer_id = $1 AND idempotency_key = $2', [customer.id, idempotencyKey]);
      if (prev) return { orderId: prev.id, replay: true };
    }
    const priced = await priceCart(c, items, { lock: true });
    if (priced.problems.length) throw new HttpError(409, priced.problems[0].message, priced.problems, 'CART_UNAVAILABLE');
    if (!priced.lines.length) throw new HttpError(422, 'Your cart is empty.');
    // The app shows a total computed from the prices it loaded. If prices/offers changed since, stop and show the new total.
    if (expectedTotal != null && Math.abs(expectedTotal - priced.net) > 1)
      throw new HttpError(409, `Prices have changed since you added these items. The new total is Rs. ${Math.round(priced.total).toLocaleString()}.`,
        [{ path: 'amount', message: 'price_changed', subtotal: priced.subtotal, discount: priced.discount, total: priced.total }], 'PRICE_CHANGED');
    const st = await getSettings();
    const order = await c.one(
      `INSERT INTO orders (customer_id, subtotal, discount, tax, total, payment_method, payment_status, status, mart_location, terminal_id, idempotency_key)
       VALUES ($1,$2,$3,$4,$5,$6,'pending','pending',$7,$8,$9) RETURNING id, order_no`,
      [customer.id, priced.subtotal, priced.discount, priced.tax, priced.total, METHOD_LABELS[method] || method, st.mart_location,
        terminalId || 'Scartigo App Self-Checkout', idempotencyKey || null]);
    for (const l of priced.lines) {
      const p = l.product;
      await c.query(
        `INSERT INTO order_items (order_id, product_id, name, brand, category, barcode, image, unit_price, discount_percentage, quantity, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [order.id, p.id, p.name, p.brand, p.category_name, p.barcode, p.image, p.price, l.pct, l.quantity, l.net]);
      await c.query('UPDATE products SET stock = stock - $2 WHERE id = $1', [p.id, l.quantity]);   // reserve
      await c.query(`INSERT INTO stock_movements (product_id, product_name, delta, reason, before_qty, after_qty, by_name, order_id)
                     VALUES ($1,$2,$3,'sale',$4,$5,$6,$7)`, [p.id, p.name, -l.quantity, p.stock, p.stock - l.quantity, `App order ${order.order_no}`, order.id]);
    }
    await c.query(`INSERT INTO payments (order_id, provider, method, amount, status, transaction_id) VALUES ($1,$2,$3,$4,'pending',$5)`,
      [order.id, provider, method, priced.total, newTransactionId()]);
    return { orderId: order.id, orderNo: order.order_no, total: priced.total, replay: false };
  });
}

export async function markPaid(orderId, { providerRef = null, cardBrand = null, cardLast4 = null, method = null } = {}) {
  return tx(async (c) => {
    const o = await c.one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!o) throw new HttpError(404, 'Order not found.');
    if (o.payment_status === 'paid') return o;                    // idempotent (webhook + client confirm)
    if (o.status !== 'pending') throw new HttpError(409, `This order is already ${o.status}.`);
    const points = Math.floor(Number(o.total) / 100);             // 1 point per Rs. 100
    await c.query(`UPDATE payments SET status = 'succeeded', provider_ref = COALESCE($2, provider_ref), card_brand = COALESCE($3, card_brand),
                   card_last4 = COALESCE($4, card_last4) WHERE order_id = $1 AND status IN ('pending','requires_action')`, [o.id, providerRef, cardBrand, cardLast4]);
    const label = cardLast4 ? `${method === 'card' || !method ? 'Card' : METHOD_LABELS[method]} (•••• ${cardLast4})` : o.payment_method;
    const upd = await c.one(`UPDATE orders SET payment_status = 'paid', status = 'completed', points_earned = $2, payment_method = $3 WHERE id = $1 RETURNING *`,
      [o.id, points, label]);
    if (o.customer_id) {
      await c.query(`UPDATE customers SET points = points + $2,
          member_tier = CASE WHEN points + $2 >= 2000 THEN 'Platinum Mart Member' WHEN points + $2 >= 500 THEN 'Gold Mart Member' ELSE member_tier END
        WHERE id = $1`, [o.customer_id, points]);
      await c.query(`INSERT INTO interaction_events (customer_id, type, product_id, category_slug)
          SELECT $1, 'productPurchased', oi.product_id, cat.slug FROM order_items oi
            LEFT JOIN products p ON p.id = oi.product_id LEFT JOIN categories cat ON cat.id = p.category_id
           WHERE oi.order_id = $2 AND oi.product_id IS NOT NULL`, [o.customer_id, o.id]);
      await c.query(`DELETE FROM cart_items WHERE customer_id = $1`, [o.customer_id]);
      await c.query(`INSERT INTO notifications (title, message, type, audience, customer_id, sent_by)
          VALUES ($1,$2,'order','customer',$3,'system')`,
        ['Order Completed & Verified', `Your order #${o.order_no} for Rs. ${Math.round(Number(o.total)).toLocaleString()} has been paid. You earned ${points} mart points.`, o.customer_id]);
    }
    return upd;
  });
}

export async function markFailed(orderId, reason, { cancel = true } = {}) {
  return tx(async (c) => {
    const o = await c.one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!o || o.status !== 'pending') return o;
    await c.query(`UPDATE payments SET status = 'failed', failure_reason = $2 WHERE order_id = $1 AND status IN ('pending','requires_action')`, [o.id, String(reason || '').slice(0, 200)]);
    await c.query(`UPDATE orders SET payment_status = 'failed', status = $2 WHERE id = $1`, [o.id, cancel ? 'cancelled' : 'pending']);
    await releaseStock(c, o, 'sale_reversal');
    return o;
  });
}

async function releaseStock(c, o, reason) {
  const items = await c.many('SELECT product_id, name, quantity FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL ORDER BY product_id', [o.id]);
  for (const it of items) {
    const p = await c.one('UPDATE products SET stock = stock + $2 WHERE id = $1 RETURNING stock', [it.product_id, it.quantity]);
    if (p) await c.query(`INSERT INTO stock_movements (product_id, product_name, delta, reason, before_qty, after_qty, by_name, order_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [it.product_id, it.name, it.quantity, reason, p.stock - it.quantity, p.stock, `Order ${o.order_no}`, o.id]);
  }
}

// Called by the admin dashboard after the payment provider confirmed the refund.
export async function markRefunded(orderId, { reason, by, restock = false }) {
  return tx(async (c) => {
    const o = await c.one('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    if (!o) throw new HttpError(404, 'Order not found.');
    if (o.payment_status !== 'paid' || o.status === 'refunded') throw new HttpError(409, 'Only paid orders can be refunded.');
    await c.query(`UPDATE payments SET status = 'refunded', refunded_amount = amount WHERE order_id = $1 AND status = 'succeeded'`, [o.id]);
    await c.query(`UPDATE orders SET status = 'refunded', payment_status = 'refunded', refund_reason = $2, refunded_by = $3 WHERE id = $1`, [o.id, reason, by]);
    if (o.customer_id) {
      await c.query('UPDATE customers SET points = GREATEST(0, points - $2) WHERE id = $1', [o.customer_id, o.points_earned || 0]);
      await c.query(`INSERT INTO notifications (title, message, type, audience, customer_id, sent_by) VALUES ($1,$2,'order','customer',$3,'system')`,
        ['Refund processed', `Order #${o.order_no} was refunded (Rs. ${Math.round(Number(o.total)).toLocaleString()}). It can take 5–7 working days to reach your account.`, o.customer_id]);
    }
    if (restock) await releaseStock(c, o, 'returned');
    return o;
  });
}

export const paymentFor = (orderId) => one(`SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, [orderId]);

// Order shape used by the mobile app (Frontend/src/types Order)
export async function appOrders(where, params) {
  const rows = await many(
    `SELECT o.*, coalesce(json_agg(json_build_object(
        'productId', oi.product_id, 'name', oi.name, 'brand', oi.brand, 'category', oi.category, 'barcode', oi.barcode, 'image', oi.image,
        'unitPrice', oi.unit_price, 'discountPercentage', oi.discount_percentage, 'quantity', oi.quantity, 'lineTotal', oi.line_total,
        'cur', CASE WHEN p.id IS NULL THEN NULL ELSE json_build_object('description', p.description, 'ingredients', p.ingredients, 'unit', p.unit,
              'rating', p.rating, 'ratingCount', p.rating_count, 'stock', p.stock, 'available', p.available, 'slug', cat.slug) END
      ) ORDER BY oi.id) FILTER (WHERE oi.id IS NOT NULL), '[]') AS items
       FROM orders o
       LEFT JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN products p ON p.id = oi.product_id
       LEFT JOIN categories cat ON cat.id = p.category_id
      WHERE ${where} GROUP BY o.id ORDER BY o.created_at DESC`, params);
  return rows.map(toAppOrder);
}
const APP_PAY_STATUS = { paid: 'completed', pending: 'pending', failed: 'failed', refunded: 'refunded' };
export function toAppOrder(o) {
  return {
    id: o.order_no,
    orderId: o.id,
    items: o.items.map((i) => ({
      quantity: i.quantity,
      product: {
        id: i.productId || `deleted-${i.barcode}`, name: i.name, brand: i.brand, category: i.cur?.slug || i.category.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
        description: i.cur?.description || '', ingredients: i.cur?.ingredients || [], price: Number(i.unitPrice), discountPercentage: Number(i.discountPercentage),
        image: i.image, barcode: i.barcode || '', available: !!(i.cur?.available && i.cur?.stock > 0), rating: Number(i.cur?.rating) || undefined,
        ratingCount: i.cur?.ratingCount || 0, unit: i.cur?.unit || undefined, stockQuantity: i.cur?.stock ?? 0,
      },
    })),
    subtotal: Number(o.subtotal), discount: Number(o.discount), tax: Number(o.tax), total: Number(o.total),
    paymentMethod: o.payment_method, paymentStatus: APP_PAY_STATUS[o.payment_status] || o.payment_status, status: o.status,
    createdAt: o.created_at, martLocation: o.mart_location || undefined, terminalId: o.terminal_id || undefined, pointsEarned: o.points_earned,
  };
}

/**
 * The gateway has captured money for this order. Normally that marks it paid. If the order was already
 * cancelled meanwhile (e.g. it expired while the shopper sat on the 3-D Secure screen), the money is sent
 * straight back so a shopper is never charged for an order they don't get.
 */
export async function settleCapturedPayment(orderId, info) {
  try {
    return await markPaid(orderId, info);
  } catch (e) {
    if (e.status !== 409) throw e;
    const pay = await paymentFor(orderId);
    if (pay?.provider === 'stripe' && pay.provider_ref) {
      const { providerFor } = await import('./payments/index.js');
      await providerFor('stripe').refund({ ...pay, provider_ref: info.providerRef || pay.provider_ref });
      await one(`UPDATE payments SET failure_reason = 'Captured after the order was cancelled; refunded automatically.' WHERE id = $1 RETURNING id`, [pay.id]);
      console.warn('[payments] late capture refunded for order', orderId);
    }
    return null;
  }
}
