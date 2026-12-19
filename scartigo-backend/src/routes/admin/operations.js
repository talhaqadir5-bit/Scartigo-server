// Admin: orders, refunds, customers, scan analytics, notifications.
import { Router } from 'express';
import { z } from 'zod';
import { one, many, query } from '../../db/pool.js';
import { requirePerm } from '../../middleware/staffAuth.js';
import { HttpError, validate, qs, pageOf, paged, likeEsc } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { markPaid, markFailed, markRefunded, paymentFor } from '../../services/orders.js';
import { providerFor } from '../../services/payments/index.js';

const router = Router();
const dirOf = (req) => (req.query.dir === 'asc' ? 'ASC' : 'DESC');

// ======================= orders =======================
const ORDER_SELECT = `SELECT o.*, coalesce(cu.name, 'Guest') AS customer_name,
    (SELECT coalesce(json_agg(json_build_object('productId', oi.product_id, 'name', oi.name, 'category', oi.category, 'unitPrice', oi.unit_price,
        'discountPercentage', oi.discount_percentage, 'quantity', oi.quantity, 'lineTotal', oi.line_total) ORDER BY oi.id), '[]')
       FROM order_items oi WHERE oi.order_id = o.id) AS items
  FROM orders o LEFT JOIN customers cu ON cu.id = o.customer_id`;
const orderOut = (o) => ({
  id: o.id, orderNo: o.order_no, customerId: o.customer_id, customerName: o.customer_name, items: o.items.map((i) => ({ ...i, productId: i.productId || `deleted-${o.id}-${i.name}` })),
  subtotal: Number(o.subtotal), discount: Number(o.discount), tax: Number(o.tax), total: Number(o.total), paymentMethod: o.payment_method,
  paymentStatus: o.payment_status, status: o.status, refundReason: o.refund_reason || undefined, refundedBy: o.refunded_by || undefined,
  martLocation: o.mart_location, terminalId: o.terminal_id, createdAt: o.created_at, updatedAt: o.updated_at,
});
const ORDER_SORT = { createdAt: 'o.created_at', total: 'o.total', orderNo: 'o.order_no' };

router.get('/orders', requirePerm('orders:read', 'payments:read'), async (req, res) => {
  const where = []; const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
  if (qs(req.query.status)) add('o.status = ?', qs(req.query.status));
  if (qs(req.query.paymentStatus)) add('o.payment_status = ?', qs(req.query.paymentStatus));
  if (qs(req.query.method)) add('o.payment_method = ?', qs(req.query.method));
  if (qs(req.query.q).trim()) add('(o.order_no ILIKE ? OR cu.name ILIKE ?)', likeEsc(qs(req.query.q).trim()));
  const pg = pageOf(req);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows, cnt] = await Promise.all([
    many(`${ORDER_SELECT} ${w} ORDER BY ${ORDER_SORT[qs(req.query.sort)] || 'o.created_at'} ${dirOf(req)}, o.id LIMIT ${pg.limit} OFFSET ${pg.offset}`, params),
    one(`SELECT count(*) n FROM orders o LEFT JOIN customers cu ON cu.id = o.customer_id ${w}`, params),
  ]);
  res.json(paged(rows.map(orderOut), cnt.n, pg));
});

router.get('/orders/:id', requirePerm('orders:read', 'payments:read'), async (req, res) => {
  const o = await one(`${ORDER_SELECT} WHERE o.id = $1`, [req.params.id]);
  if (!o) throw new HttpError(404, 'Order not found.');
  const pay = await paymentFor(o.id);
  res.json({ ...orderOut(o), payment: pay && { provider: pay.provider, status: pay.status, transactionId: pay.transaction_id, cardBrand: pay.card_brand,
    cardLast4: pay.card_last4, failureReason: pay.failure_reason, amount: Number(pay.amount) } });
});

// "Pay at counter" orders are pending until a cashier confirms payment (completed) or voids them (cancelled).
const TRANSITIONS = { pending: ['completed', 'cancelled'], completed: [], cancelled: [], refunded: [] };
router.patch('/orders/:id/status', requirePerm('orders:write'), async (req, res) => {
  const { status } = validate(z.object({ status: z.enum(['completed', 'cancelled']) }).strict(), req.body);
  const o = await one('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  if (!o) throw new HttpError(404, 'Order not found.');
  if (!(TRANSITIONS[o.status] || []).includes(status)) throw new HttpError(409, `A ${o.status} order cannot be marked ${status}.`);
  if (status === 'completed') await markPaid(o.id, {});
  else await markFailed(o.id, `Cancelled by ${req.user.name}`);
  await audit(req, 'orders.status', o.order_no, { from: o.status, to: status });
  res.json(orderOut(await one(`${ORDER_SELECT} WHERE o.id = $1`, [o.id])));
});

router.post('/orders/:id/refund', requirePerm('orders:refund'), async (req, res) => {
  const { reason, restock } = validate(z.object({ reason: z.string().trim().min(5, 'Give a short reason').max(300), restock: z.boolean().optional() }).strict(), req.body);
  const o = await one('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  if (!o) throw new HttpError(404, 'Order not found.');
  if (o.payment_status !== 'paid' || o.status === 'refunded') throw new HttpError(409, 'Only paid orders can be refunded.');
  const pay = await paymentFor(o.id);
  // money goes back through the original gateway first; the order is only marked refunded if that succeeds
  if (pay && pay.status === 'succeeded' && providerFor(pay.provider)?.refund) {
    try { await providerFor(pay.provider).refund(pay); } catch (e) {
      console.error('[refund] provider error', e.message);
      throw new HttpError(502, 'The payment provider could not process the refund. Nothing was changed; please try again.');
    }
  }
  await markRefunded(o.id, { reason, by: req.user.name, restock: !!restock });
  await audit(req, 'orders.refund', o.order_no, { amount: Number(o.total), reason });
  res.json(orderOut(await one(`${ORDER_SELECT} WHERE o.id = $1`, [o.id])));
});

// ======================= customers =======================
const CUSTOMER_SORT = { createdAt: 'c.created_at', name: 'c.name', totalSpent: 'total_spent', orderCount: 'order_count' };
const customerOut = (c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, status: c.status, memberTier: c.member_tier, points: c.points,
  lastActiveAt: c.last_active_at, createdAt: c.created_at, updatedAt: c.updated_at,
  ...(c.order_count !== undefined ? { orderCount: c.order_count, totalSpent: Math.round(Number(c.total_spent)) } : {}) });

router.get('/customers', requirePerm('customers:read'), async (req, res) => {
  const where = ["c.status <> 'deleted'"]; const params = [];
  const st = qs(req.query.status);
  if (st) { params.push(st); where.push(`c.status = $${params.length}`); }
  const q = qs(req.query.q).trim();
  if (q) { params.push(likeEsc(q)); where.push(`(c.name ILIKE $${params.length} OR c.email::text ILIKE $${params.length} OR c.phone ILIKE $${params.length})`); }
  const pg = pageOf(req);
  const rows = await many(`SELECT c.*, coalesce(s.order_count, 0) AS order_count, coalesce(s.total_spent, 0) AS total_spent, count(*) OVER() AS total_count
      FROM customers c LEFT JOIN (SELECT customer_id, count(*) AS order_count, sum(total) AS total_spent FROM orders WHERE payment_status = 'paid' GROUP BY customer_id) s
        ON s.customer_id = c.id
     WHERE ${where.join(' AND ')} ORDER BY ${CUSTOMER_SORT[qs(req.query.sort)] || 'c.created_at'} ${dirOf(req)}, c.id LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
  res.json(paged(rows.map(customerOut), rows[0]?.total_count || 0, pg));
});

router.get('/customers/:id', requirePerm('customers:read'), async (req, res) => {
  const c = await one('SELECT * FROM customers WHERE id = $1', [req.params.id]);
  if (!c) throw new HttpError(404, 'Customer not found.');
  const [orders, fav] = await Promise.all([
    many(`${ORDER_SELECT} WHERE o.customer_id = $1 ORDER BY o.created_at DESC LIMIT 20`, [c.id]),
    one(`SELECT oi.category, sum(oi.quantity) q FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.customer_id = $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 1`, [c.id]),
  ]);
  res.json({ ...customerOut(c), favourite: fav?.category || '—', orders: orders.map(orderOut) });
});

router.patch('/customers/:id', requirePerm('customers:write'), async (req, res) => {
  const { status } = validate(z.object({ status: z.enum(['active', 'blocked']) }).strict(), req.body);
  const c = await one(`UPDATE customers SET status = $2 WHERE id = $1 AND status <> 'deleted' RETURNING *`, [req.params.id, status]);
  if (!c) throw new HttpError(404, 'Customer not found.');
  if (status === 'blocked') await query('UPDATE customer_sessions SET revoked = true WHERE customer_id = $1', [c.id]); // sign out of the app now
  await audit(req, `customers.${status === 'blocked' ? 'block' : 'unblock'}`, c.email);
  res.json(customerOut(c));
});

// ======================= scan analytics =======================
router.get('/scans', requirePerm('scans:read'), async (req, res) => {
  const where = []; const params = [];
  const r = qs(req.query.result);
  if (r) { params.push(r); where.push(`result = $${params.length}`); }
  const q = qs(req.query.q).trim();
  if (q) { params.push(likeEsc(q)); where.push(`(barcode ILIKE $${params.length} OR product_name ILIKE $${params.length})`); }
  const pg = pageOf(req);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows, cnt] = await Promise.all([
    many(`SELECT * FROM scans ${w} ORDER BY created_at DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`, params),
    one(`SELECT count(*) n FROM scans ${w}`, params),
  ]);
  res.json(paged(rows.map((s) => ({ id: s.id, barcode: s.barcode, productId: s.product_id, productName: s.product_name, result: s.result, addedToCart: s.added_to_cart, createdAt: s.created_at })), cnt.n, pg));
});

router.get('/scans/summary', requirePerm('scans:read'), async (_req, res) => {
  const [s, top, missing] = await Promise.all([
    one(`SELECT count(*) total, count(*) FILTER (WHERE result = 'found') found, count(*) FILTER (WHERE result = 'found' AND added_to_cart) carted FROM scans`),
    many(`SELECT product_name AS name, count(*) AS count FROM scans WHERE result = 'found' GROUP BY 1 ORDER BY 2 DESC LIMIT 6`),
    many(`SELECT barcode, count(*) AS count FROM scans WHERE result <> 'found' GROUP BY 1 ORDER BY 2 DESC LIMIT 6`),
  ]);
  res.json({
    total: s.total, found: s.found, notFound: s.total - s.found,
    successRate: s.total ? Math.round((s.found / s.total) * 1000) / 10 : 0,
    addToCartRate: s.found ? Math.round((s.carted / s.found) * 1000) / 10 : 0,
    topProducts: top, missing,
  });
});

// ======================= notifications (broadcast to app users) =======================
const notifSchema = z.object({
  title: z.string().trim().min(3).max(80),
  message: z.string().trim().min(3).max(240),
  type: z.enum(['discount', 'offer', 'recommendation', 'order', 'system']),
  audience: z.enum(['all', 'active_30d', 'new_users']),
}).strict();
const notifOut = (n) => ({ id: n.id, title: n.title, message: n.message, type: n.type, audience: n.audience, status: n.status, sentAt: n.sent_at, sentBy: n.sent_by,
  reads: n.reads, createdAt: n.created_at, updatedAt: n.updated_at });

router.get('/notifications', requirePerm('notifications:read'), async (req, res) => {
  const params = []; const where = ["audience <> 'customer'"];
  const q = qs(req.query.q).trim();
  if (q) { params.push(likeEsc(q)); where.push(`(title ILIKE $1 OR message ILIKE $1 OR type ILIKE $1)`); }
  const pg = pageOf(req);
  const sort = qs(req.query.sort) === 'title' ? 'title' : 'created_at';
  const rows = await many(`SELECT n.*, (SELECT count(*) FROM notification_reads r WHERE r.notification_id = n.id) AS reads, count(*) OVER() AS total_count
      FROM notifications n WHERE ${where.join(' AND ')} ORDER BY ${sort} ${dirOf(req)} LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
  res.json(paged(rows.map(notifOut), rows[0]?.total_count || 0, pg));
});
router.get('/notifications/:id', requirePerm('notifications:read'), async (req, res) => {
  const n = await one(`SELECT * FROM notifications WHERE id = $1 AND audience <> 'customer'`, [req.params.id]);
  if (!n) throw new HttpError(404, 'Notification not found.');
  res.json(notifOut(n));
});
router.post('/notifications', requirePerm('notifications:write'), async (req, res) => {
  const d = validate(notifSchema, req.body);
  const n = await one(`INSERT INTO notifications (title, message, type, audience, status, sent_by) VALUES ($1,$2,$3,$4,'sent',$5) RETURNING *`,
    [d.title, d.message, d.type, d.audience, req.user.name]);
  await audit(req, 'notifications.create', d.title);
  res.status(201).json(notifOut(n));
});
router.delete('/notifications/:id', requirePerm('notifications:write'), async (req, res) => {
  const n = await one(`DELETE FROM notifications WHERE id = $1 AND audience <> 'customer' RETURNING title`, [req.params.id]);
  if (!n) throw new HttpError(404, 'Notification not found.');
  await audit(req, 'notifications.delete', n.title);
  res.json({ ok: true });
});

export default router;
