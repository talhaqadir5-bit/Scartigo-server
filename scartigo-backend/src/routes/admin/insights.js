// Admin: dashboard analytics, payment summary, CSV reports, Scart AI monitoring. Aggregations run in SQL.
import { Router } from 'express';
import { z } from 'zod';
import { one, many, query } from '../../db/pool.js';
import { requirePerm } from '../../middleware/staffAuth.js';
import { HttpError, validate, qs, qn, pageOf, paged, likeEsc } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { csvCell } from '../../lib/security.js';
import { invalidateAiConfig } from '../../services/chatbot.js';

const router = Router();
const r0 = (n) => Math.round(Number(n) || 0);
const delta = (cur, prev) => (prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);
const day = (d) => new Date(d).toISOString().slice(0, 10);

// ---------------- dashboard overview ----------------
router.get('/analytics/overview', requirePerm('dashboard:view'), async (req, res) => {
  const want = qn(req.query.days, 30, 1, 365);
  const days = [7, 30, 90].includes(want) ? want : 30;
  const P = [days];
  const range = `now() - make_interval(days => $1)`;
  const prevRange = `now() - make_interval(days => $1 * 2)`;
  const [k, series, cats, top, mix, recent, live, counts] = await Promise.all([
    one(`SELECT
        coalesce(sum(total) FILTER (WHERE created_at >= ${range}), 0) AS revenue,
        count(*) FILTER (WHERE created_at >= ${range}) AS orders,
        coalesce(sum(total) FILTER (WHERE created_at >= ${prevRange} AND created_at < ${range}), 0) AS prev_revenue,
        count(*) FILTER (WHERE created_at >= ${prevRange} AND created_at < ${range}) AS prev_orders
      FROM orders WHERE payment_status = 'paid' AND created_at >= ${prevRange}`, P),
    many(`SELECT to_char(d, 'YYYY-MM-DD') AS date,
        coalesce((SELECT sum(total) FROM orders o WHERE o.payment_status = 'paid' AND o.created_at >= d AND o.created_at < d + interval '1 day'), 0) AS revenue,
        (SELECT count(*) FROM orders o WHERE o.payment_status = 'paid' AND o.created_at >= d AND o.created_at < d + interval '1 day') AS orders,
        (SELECT count(*) FROM scans s WHERE s.created_at >= d AND s.created_at < d + interval '1 day') AS scans
      FROM generate_series(date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => $1 - 1), date_trunc('day', now() AT TIME ZONE 'UTC'), interval '1 day') AS g(d)`, P),
    many(`SELECT oi.category AS name, sum(oi.line_total) AS value, coalesce(max(c.color), '#FF9E20') AS color
        FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN categories c ON lower(c.name) = lower(oi.category)
       WHERE o.payment_status = 'paid' AND o.created_at >= ${range} GROUP BY 1 ORDER BY 2 DESC`, P),
    many(`SELECT oi.name, sum(oi.quantity) AS units FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.payment_status = 'paid' AND o.created_at >= ${range} GROUP BY 1 ORDER BY 2 DESC LIMIT 6`, P),
    many(`SELECT payment_method AS name, count(*) AS value FROM orders WHERE payment_status = 'paid' AND created_at >= ${range} GROUP BY 1 ORDER BY 2 DESC`, P),
    many(`SELECT o.id, o.order_no, coalesce(c.name, 'Guest') AS customer_name, o.total, o.status, o.payment_status, o.created_at
        FROM orders o LEFT JOIN customers c ON c.id = o.customer_id ORDER BY o.created_at DESC LIMIT 6`),
    many(`SELECT id, barcode, product_name, result, created_at FROM scans ORDER BY created_at DESC LIMIT 7`),
    one(`SELECT
        (SELECT count(*) FROM scans WHERE created_at >= ${range}) AS scans,
        (SELECT count(*) FROM scans WHERE created_at >= ${prevRange} AND created_at < ${range}) AS prev_scans,
        (SELECT count(*) FROM ai_chats WHERE created_at >= ${range}) AS chats,
        (SELECT count(*) FROM ai_chats WHERE created_at >= ${prevRange} AND created_at < ${range}) AS prev_chats,
        (SELECT count(*) FROM customers WHERE status = 'active') AS customers,
        (SELECT count(*) FROM products WHERE stock <= low_stock_threshold) AS low_stock`, P),
  ]);
  const revenue = Number(k.revenue), prevRevenue = Number(k.prev_revenue);
  res.json({
    days,
    kpis: {
      revenue: { value: r0(revenue), delta: delta(revenue, prevRevenue) },
      orders: { value: k.orders, delta: delta(k.orders, k.prev_orders) },
      avgOrder: { value: k.orders ? r0(revenue / k.orders) : 0, delta: delta(revenue / (k.orders || 1), prevRevenue / (k.prev_orders || 1)) },
      scans: { value: counts.scans, delta: delta(counts.scans, counts.prev_scans) },
      aiChats: { value: counts.chats, delta: delta(counts.chats, counts.prev_chats) },
      customers: { value: counts.customers, delta: null },
      lowStock: { value: counts.low_stock, delta: null },
    },
    series: series.map((s) => ({ date: s.date, revenue: r0(s.revenue), orders: s.orders, scans: s.scans })),
    categorySales: cats.map((c) => ({ name: c.name, value: r0(c.value), color: c.color })),
    topProducts: top.map((t) => ({ name: t.name, units: Number(t.units) })),
    paymentMix: mix,
    recentOrders: recent.map((o) => ({ id: o.id, orderNo: o.order_no, customerName: o.customer_name, total: Number(o.total), status: o.status, paymentStatus: o.payment_status, createdAt: o.created_at })),
    liveScans: live.map((s) => ({ id: s.id, barcode: s.barcode, productName: s.product_name, result: s.result, createdAt: s.created_at })),
  });
});

// ---------------- payments summary ----------------
router.get('/analytics/payments', requirePerm('payments:read'), async (_req, res) => {
  const s = await one(`SELECT count(*) AS all_count,
      count(*) FILTER (WHERE payment_status = 'paid') AS paid_n, coalesce(sum(total) FILTER (WHERE payment_status = 'paid'), 0) AS paid_amt,
      count(*) FILTER (WHERE payment_status = 'failed') AS failed_n, coalesce(sum(total) FILTER (WHERE payment_status = 'failed'), 0) AS failed_amt,
      count(*) FILTER (WHERE payment_status = 'refunded') AS ref_n, coalesce(sum(total) FILTER (WHERE payment_status = 'refunded'), 0) AS ref_amt,
      coalesce(sum(discount) FILTER (WHERE payment_status = 'paid'), 0) AS discounts
    FROM orders`);
  res.json({
    paid: { count: s.paid_n, amount: r0(s.paid_amt) },
    failed: { count: s.failed_n, amount: r0(s.failed_amt) },
    refunded: { count: s.ref_n, amount: r0(s.ref_amt) },
    discountsGiven: r0(s.discounts),
    successRate: s.all_count ? Math.round((s.paid_n / s.all_count) * 1000) / 10 : 0,
  });
});

// ---------------- CSV exports ----------------
const REPORTS = {
  sales: {
    head: ['Order', 'Date', 'Customer', 'Items', 'Subtotal', 'Discount', 'Total', 'Payment method', 'Payment status'],
    sql: `SELECT o.order_no, o.created_at, coalesce(c.name, 'Guest'), (SELECT coalesce(sum(quantity),0) FROM order_items WHERE order_id = o.id),
            o.subtotal, o.discount, o.total, o.payment_method, o.payment_status
          FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.created_at >= now() - make_interval(days => $1) ORDER BY o.created_at`, ranged: true },
  products: {
    head: ['Product', 'Brand', 'Category', 'Barcode', 'Price', 'Discount %', 'Stock', 'Available'],
    sql: `SELECT p.name, p.brand, c.name, p.barcode, p.price, p.discount_percentage, p.stock, p.available FROM products p JOIN categories c ON c.id = p.category_id ORDER BY p.name` },
  inventory: {
    head: ['Product', 'Barcode', 'Stock', 'Low-stock threshold', 'State'],
    sql: `SELECT name, barcode, stock, low_stock_threshold, CASE WHEN stock = 0 THEN 'out' WHEN stock <= low_stock_threshold THEN 'low' ELSE 'ok' END FROM products ORDER BY stock, name` },
  scans: {
    head: ['Time', 'Barcode', 'Product', 'Result', 'Added to cart'],
    sql: `SELECT created_at, barcode, product_name, result, added_to_cart FROM scans WHERE created_at >= now() - make_interval(days => $1) ORDER BY created_at`, ranged: true },
  customers: {
    perm: 'customers:read',
    head: ['Name', 'Email', 'Phone', 'Status', 'Joined'],
    sql: `SELECT name, email, phone, status, created_at FROM customers WHERE status <> 'deleted' ORDER BY created_at` },
};

router.get('/reports/:type', requirePerm('reports:read'), async (req, res, next) => {
  const rep = REPORTS[req.params.type];
  if (!rep) throw new HttpError(404, 'Unknown report.');
  if (rep.perm) return requirePerm(rep.perm)(req, res, (e) => (e ? next(e) : sendReport(req, res, rep)));
  return sendReport(req, res, rep);
});
async function sendReport(req, res, rep) {
  const days = qn(req.query.days, 30, 1, 365);
  const rows = (await query({ text: rep.sql, values: rep.ranged ? [days] : [], rowMode: 'array' })).rows;
  if (req.query.format === 'csv') {
    await audit(req, 'reports.export', req.params.type, { days, rows: rows.length });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="scartigo-${req.params.type}-${day(Date.now())}.csv"` });
    return res.send('﻿' + [rep.head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n'));
  }
  res.json({ type: req.params.type, head: rep.head, rows: rows.slice(0, 8), total: rows.length });
}

// ---------------- Scart AI assistant monitoring ----------------
router.get('/ai/summary', requirePerm('ai:read'), async (_req, res) => {
  const [s, topics] = await Promise.all([
    one(`SELECT count(*) total, count(*) FILTER (WHERE flagged) flagged, count(*) FILTER (WHERE helpful IS NOT NULL) rated,
        count(*) FILTER (WHERE helpful) helpful, coalesce(avg(avg_response_ms), 0) avg_ms,
        coalesce((SELECT count(*)::float FROM ai_messages) / nullif(count(*), 0), 0) avg_msgs FROM ai_chats`),
    many(`SELECT topic AS name, count(*) AS value FROM ai_chats GROUP BY 1 ORDER BY 2 DESC`),
  ]);
  res.json({
    total: s.total, avgMessages: Math.round(s.avg_msgs * 10) / 10,
    helpfulRate: s.rated ? Math.round((s.helpful / s.rated) * 1000) / 10 : 0,
    flagged: s.flagged, avgResponseMs: r0(s.avg_ms), topics,
  });
});

router.get('/ai/chats', requirePerm('ai:read'), async (req, res) => {
  const where = []; const params = [];
  if (qs(req.query.flagged) === '1') where.push('a.flagged');
  if (qs(req.query.topic)) { params.push(qs(req.query.topic)); where.push(`a.topic = $${params.length}`); }
  const q = qs(req.query.q).trim();
  if (q) { params.push(likeEsc(q)); where.push(`(c.name ILIKE $${params.length} OR a.topic ILIKE $${params.length} OR EXISTS (SELECT 1 FROM ai_messages m WHERE m.chat_id = a.id AND m.text ILIKE $${params.length}))`); }
  const pg = pageOf(req);
  const rows = await many(`SELECT a.*, coalesce(c.name, 'Guest') AS customer_name,
        (SELECT text FROM ai_messages m WHERE m.chat_id = a.id ORDER BY id LIMIT 1) AS preview,
        (SELECT count(*) FROM ai_messages m WHERE m.chat_id = a.id) AS message_count, count(*) OVER() AS total_count
      FROM ai_chats a LEFT JOIN customers c ON c.id = a.customer_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY a.created_at DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
  res.json(paged(rows.map((a) => ({ id: a.id, customerId: a.customer_id, customerName: a.customer_name, topic: a.topic, helpful: a.helpful, flagged: a.flagged,
    avgResponseMs: a.avg_response_ms, preview: a.preview || '', messageCount: a.message_count, createdAt: a.created_at })), rows[0]?.total_count || 0, pg));
});

router.get('/ai/chats/:id', requirePerm('ai:read'), async (req, res) => {
  const a = await one(`SELECT a.*, coalesce(c.name, 'Guest') AS customer_name FROM ai_chats a LEFT JOIN customers c ON c.id = a.customer_id WHERE a.id = $1`, [req.params.id]);
  if (!a) throw new HttpError(404, 'Conversation not found.');
  const msgs = await many('SELECT role, text, created_at FROM ai_messages WHERE chat_id = $1 ORDER BY id', [a.id]);
  res.json({ id: a.id, customerId: a.customer_id, customerName: a.customer_name, topic: a.topic, helpful: a.helpful, flagged: a.flagged,
    avgResponseMs: a.avg_response_ms, model: a.model, createdAt: a.created_at, messages: msgs.map((m) => ({ role: m.role, text: m.text, createdAt: m.created_at })) });
});

router.patch('/ai/chats/:id', requirePerm('ai:write'), async (req, res) => {
  const { flagged } = validate(z.object({ flagged: z.boolean() }).strict(), req.body);
  const a = await one('UPDATE ai_chats SET flagged = $2 WHERE id = $1 RETURNING id', [req.params.id, flagged]);
  if (!a) throw new HttpError(404, 'Conversation not found.');
  await audit(req, flagged ? 'ai.flag' : 'ai.unflag', a.id);
  res.json({ ok: true });
});

const aiConfigSchema = z.object({
  enabled: z.boolean(),
  tone: z.enum(['friendly', 'professional', 'concise']),
  quickPrompts: z.array(z.string().trim().min(3).max(80)).min(1).max(8),
  blockedTopics: z.array(z.string().trim().min(2).max(40)).max(20),
}).strict();
const aiOut = (c) => ({ id: String(c.id), enabled: c.enabled, tone: c.tone, blockedTopics: c.blocked_topics, quickPrompts: c.quick_prompts, createdAt: c.created_at, updatedAt: c.updated_at });
router.get('/ai/config', requirePerm('ai:read'), async (_req, res) => res.json(aiOut(await one('SELECT * FROM ai_config WHERE id = 1'))));
router.put('/ai/config', requirePerm('ai:write'), async (req, res) => {
  const d = validate(aiConfigSchema, req.body);
  const c = await one(`UPDATE ai_config SET enabled = $1, tone = $2, quick_prompts = $3, blocked_topics = $4 WHERE id = 1 RETURNING *`,
    [d.enabled, d.tone, d.quickPrompts, d.blockedTopics]);
  invalidateAiConfig();
  await audit(req, 'ai.config_update', 'Scart assistant');
  res.json(aiOut(c));
});

export default router;
