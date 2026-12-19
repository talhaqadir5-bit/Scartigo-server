// Mobile app: catalogue, barcode scanning, behaviour events, wishlist, cart sync, recommendations,
// reviews, notifications and app config.
import { Router } from 'express';
import { z } from 'zod';
import { perMinute } from '../../middleware/rateLimit.js';
import { config } from '../../config.js';
import { one, many, query, tx } from '../../db/pool.js';
import { requireCustomer, optionalCustomer } from '../../middleware/customerAuth.js';
import { HttpError, validate, qs, qn, isUuid } from '../../lib/http.js';
import { liveOffers } from '../../lib/pricing.js';
import { getSettings } from '../../lib/settings.js';
import { PRODUCT_COLS, PRODUCT_FROM, appProduct } from '../../lib/products.js';
import { lookupScan, markScanAddedToCart } from '../../services/barcodeLookup.js';
import { recommendFor, popular, similarTo, boughtTogether } from '../../services/recommender.js';
import { aiConfig } from '../../services/chatbot.js';
import { activeProvider } from '../../services/payments/index.js';

const router = Router();
const AVAILABLE = 'p.available AND c.active';
const perMin = (limit) => perMinute(limit);
const CATEGORY_ICONS = { beverages: 'local-cafe', snacks: 'fastfood', dairy: 'local-drink', bakery: 'bakery-dining', grocery: 'shopping-basket',
  personal_care: 'spa', household: 'cleaning-services', frozen: 'ac-unit' };

async function listProducts(where, params, { limit = 60, offset = 0, order = 'p.name ASC' } = {}) {
  const offers = await liveOffers();
  const rows = await many(`SELECT ${PRODUCT_COLS}, count(*) OVER() AS total_count FROM ${PRODUCT_FROM}
      LEFT JOIN product_stats ps ON ps.product_id = p.id WHERE ${AVAILABLE} ${where ? 'AND ' + where : ''}
      ORDER BY ${order}, p.id LIMIT ${limit} OFFSET ${offset}`, params);
  return { items: rows.map((r) => appProduct(r, offers)), total: rows[0]?.total_count || 0 };
}
// list endpoints return a plain array (what the app's services expect); paging info goes in headers
const sendList = (res, { items, total }, page, limit) => {
  res.set({ 'X-Total-Count': String(total), 'X-Page': String(page), 'X-Limit': String(limit) });
  res.json(items);
};

// ---------------- app bootstrap config ----------------
router.get('/config', async (_req, res) => {
  const [st, ai] = await Promise.all([getSettings(), aiConfig()]);
  res.json({
    storeName: st.store_name, currency: st.currency, taxRate: Number(st.tax_rate), martLocation: st.mart_location, maintenanceMode: st.maintenance_mode,
    payments: { provider: activeProvider(), methods: ['card', 'bank', 'digital_wallet', 'counter'], stripePublishableKey: activeProvider() === 'stripe' ? config.stripePublishableKey || undefined : undefined },
    assistant: { enabled: ai.enabled, quickPrompts: ai.quick_prompts },
  });
});

// ---------------- catalogue ----------------
router.get('/categories', async (_req, res) => {
  const rows = await many(`SELECT c.*, (SELECT count(*) FROM products p WHERE p.category_id = c.id AND p.available) AS n FROM categories c WHERE c.active ORDER BY c.sort_order, c.name`);
  res.json([{ id: 'all', name: 'All', icon: 'apps' }, ...rows.map((c) => ({ id: c.slug, name: c.name, icon: c.icon !== 'category' ? c.icon : CATEGORY_ICONS[c.slug] || 'category', color: c.color, productCount: c.n }))]);
});

const SORTS = { name: 'p.name ASC', price_asc: 'p.price ASC', price_desc: 'p.price DESC', rating: 'p.rating DESC', popular: 'coalesce(ps.popularity,0) DESC', newest: 'p.created_at DESC' };
router.get('/products', optionalCustomer, async (req, res) => {
  const page = qn(req.query.page, 1, 1, 10000); const limit = qn(req.query.limit, 60, 1, 100);
  const cat = qs(req.query.category).toLowerCase();
  const params = []; let where = '';
  if (cat && cat !== 'all') { params.push(cat); where = `c.slug = $1`; }
  const order = SORTS[qs(req.query.sort)] || 'coalesce(ps.popularity,0) DESC';
  sendList(res, await listProducts(where, params, { limit, offset: (page - 1) * limit, order }), page, limit);
});

router.get('/products/search', optionalCustomer, perMin(120), async (req, res) => {
  const q = qs(req.query.q).trim().slice(0, 80);
  const page = qn(req.query.page, 1, 1, 10000); const limit = qn(req.query.limit, 40, 1, 100);
  const cat = qs(req.query.category).toLowerCase();
  if (!q) return sendList(res, { items: [], total: 0 }, page, limit);
  const params = [q, `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`];
  let where = `(p.search_vector @@ websearch_to_tsquery('simple', $1) OR p.name ILIKE $2 OR p.brand ILIKE $2 OR c.name ILIKE $2 OR p.barcode = $1 OR similarity(p.name, $1) > 0.3)`;
  if (cat && cat !== 'all') { params.push(cat); where += ` AND c.slug = $${params.length}`; }
  const result = await listProducts(where, params, { limit, offset: (page - 1) * limit,
    order: `(p.name ILIKE $2)::int DESC, ts_rank(p.search_vector, websearch_to_tsquery('simple', $1)) + similarity(p.name, $1) DESC, coalesce(ps.popularity,0) DESC` });
  if (req.customer && page === 1)
    query(`INSERT INTO interaction_events (customer_id, type, search_query, category_slug) VALUES ($1,'productSearched',$2,$3)`, [req.customer.id, q, cat && cat !== 'all' ? cat : null]).catch(() => {});
  sendList(res, result, page, limit);
});

router.get('/products/special-offers', async (req, res) => {
  const limit = qn(req.query.limit, 20, 1, 100);
  const offers = await liveOffers();
  // product discounts and live admin offers (category-wide) both count
  const cats = offers.map((o) => o.category);
  const allCats = cats.includes('');
  const { items } = await listProducts(`p.stock > 0 AND (p.discount_percentage > 0 OR $1::boolean OR lower(c.name) = ANY($2))`, [allCats, cats],
    { limit: 200, order: 'p.discount_percentage DESC, coalesce(ps.popularity,0) DESC' });
  res.json(items.filter((p) => p.discountPercentage > 0).sort((a, b) => b.discountPercentage - a.discountPercentage).slice(0, limit));
});

router.get('/products/popular', async (req, res) => {
  res.json(await popular(qn(req.query.limit, 20, 1, 100), { category: qs(req.query.category) || undefined }));
});

// Barcode lookup (GET kept for simple clients). Records the scan for analytics.
router.get('/products/barcode/:code', optionalCustomer, perMin(90), async (req, res) => {
  const r = await lookupScan({ raw: req.params.code, type: qs(req.query.type), customerId: req.customer?.id });
  if (!r.found) return res.status(404).json({ error: 'Product not found in this mart.', code: 'PRODUCT_NOT_FOUND', barcode: r.barcode, external: r.external });
  res.json(r.product);
});

router.get('/products/:id', optionalCustomer, async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'Product not found.');
  const r = await one(`SELECT ${PRODUCT_COLS} FROM ${PRODUCT_FROM} WHERE p.id = $1 AND ${AVAILABLE}`, [req.params.id]);
  if (!r) throw new HttpError(404, 'Product not found.');
  res.json(appProduct(r, await liveOffers()));
});
router.get('/products/:id/similar', async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'Product not found.');
  res.json(await similarTo(req.params.id, qn(req.query.limit, 8, 1, 30)));
});
router.get('/products/:id/reviews', async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'Product not found.');
  const rows = await many(`SELECT r.rating, r.comment, r.created_at, split_part(c.name, ' ', 1) AS name FROM product_reviews r JOIN customers c ON c.id = r.customer_id
      WHERE r.product_id = $1 AND r.comment <> '' ORDER BY r.created_at DESC LIMIT 30`, [req.params.id]);
  res.json(rows.map((r) => ({ rating: r.rating, comment: r.comment, name: r.name, createdAt: r.created_at })));
});
// only shoppers who actually bought the product can rate it
router.post('/products/:id/reviews', requireCustomer, perMin(10), async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, 'Product not found.');
  const d = validate(z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(500).default('') }).strict(), req.body);
  const bought = await one(`SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.customer_id = $1 AND oi.product_id = $2 AND o.payment_status = 'paid' LIMIT 1`,
    [req.customer.id, req.params.id]);
  if (!bought) throw new HttpError(403, 'You can rate products you have bought.');
  await query(`INSERT INTO product_reviews (product_id, customer_id, rating, comment) VALUES ($1,$2,$3,$4)
      ON CONFLICT (product_id, customer_id) DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment`, [req.params.id, req.customer.id, d.rating, d.comment]);
  res.status(201).json({ ok: true });
});

// ---------------- scanning ----------------
router.post('/scan', requireCustomer, perMin(90), async (req, res) => {
  const d = validate(z.object({ code: z.string().trim().min(1).max(512), type: z.string().max(20).optional() }).strict(), req.body);
  res.json(await lookupScan({ raw: d.code, type: d.type, customerId: req.customer.id }));
});

// ---------------- behaviour events (recommendation signals) ----------------
const eventSchema = z.object({
  type: z.enum(['productViewed', 'productSearched', 'productAddedToCart', 'productPurchased', 'wishlistAdded', 'categoryViewed']),
  productId: z.string().max(64).optional(),
  category: z.string().max(40).optional(),
  searchQuery: z.string().max(80).optional(),
  timestamp: z.number().optional(),
}).strip();
router.post('/events', requireCustomer, perMin(240), async (req, res) => {
  const body = Array.isArray(req.body?.events) ? req.body.events : [req.body];
  const events = validate(z.array(eventSchema).min(1).max(50), body)
    // purchases are recorded by the server at checkout; client-sent ones are ignored so they can't be faked
    .filter((e) => e.type !== 'productPurchased' && (!e.productId || isUuid(e.productId)));
  let n = 0;
  for (const e of events) {
    const age = e.timestamp ? Math.max(0, Math.min(7 * 86400000, Date.now() - e.timestamp)) : 0;
    const ok = await query(`INSERT INTO interaction_events (customer_id, type, product_id, category_slug, search_query, created_at)
        SELECT $1, $2, p.id, COALESCE(c.slug, $4), $5, now() - make_interval(secs => $6)
          FROM (SELECT 1) x LEFT JOIN products p ON p.id = $3::uuid LEFT JOIN categories c ON c.id = p.category_id
         WHERE $3::uuid IS NULL OR p.id IS NOT NULL`,
      [req.customer.id, e.type, e.productId || null, e.category && e.category !== 'all' ? e.category.toLowerCase().slice(0, 40) : null, e.searchQuery || null, age / 1000]);
    n += ok.rowCount;
    if (e.type === 'productAddedToCart' && e.productId) await markScanAddedToCart(req.customer.id, e.productId);
  }
  res.status(202).json({ accepted: n });
});

// ---------------- recommendations ----------------
router.get('/recommendations', optionalCustomer, perMin(60), async (req, res) => {
  const limit = qn(req.query.limit, 6, 1, 30);
  const exclude = qs(req.query.exclude).split(',').filter(isUuid);
  res.json(req.customer ? await recommendFor(req.customer.id, limit, { excludeIds: exclude }) : await popular(limit));
});
router.get('/recommendations/cart', optionalCustomer, async (req, res) => {
  const ids = qs(req.query.ids, '').split(',').filter(isUuid).slice(0, 30);
  res.json(await boughtTogether(ids, qn(req.query.limit, 6, 1, 20)));
});

// ---------------- wishlist ----------------
router.get('/wishlist', requireCustomer, async (req, res) => {
  const offers = await liveOffers();
  const rows = await many(`SELECT ${PRODUCT_COLS} FROM wishlist_items w JOIN products p ON p.id = w.product_id JOIN categories c ON c.id = p.category_id
      WHERE w.customer_id = $1 ORDER BY w.created_at DESC`, [req.customer.id]);
  res.json(rows.map((r) => appProduct(r, offers)));
});
router.put('/wishlist/:productId', requireCustomer, async (req, res) => {
  if (!isUuid(req.params.productId)) throw new HttpError(404, 'Product not found.');
  const r = await query(`INSERT INTO wishlist_items (customer_id, product_id) SELECT $1, id FROM products WHERE id = $2 ON CONFLICT DO NOTHING`, [req.customer.id, req.params.productId]);
  if (r.rowCount) await query(`INSERT INTO interaction_events (customer_id, type, product_id) VALUES ($1,'wishlistAdded',$2)`, [req.customer.id, req.params.productId]);
  res.json({ ok: true });
});
router.delete('/wishlist/:productId', requireCustomer, async (req, res) => {
  if (isUuid(req.params.productId)) await query('DELETE FROM wishlist_items WHERE customer_id = $1 AND product_id = $2', [req.customer.id, req.params.productId]);
  res.json({ ok: true });
});

// ---------------- cart (server copy, so the cart follows the shopper across devices) ----------------
router.get('/cart', requireCustomer, async (req, res) => {
  const offers = await liveOffers();
  const rows = await many(`SELECT ${PRODUCT_COLS}, ci.quantity FROM cart_items ci JOIN products p ON p.id = ci.product_id JOIN categories c ON c.id = p.category_id
      WHERE ci.customer_id = $1 ORDER BY ci.updated_at`, [req.customer.id]);
  res.json(rows.map((r) => ({ product: appProduct(r, offers), quantity: r.quantity })));
});
router.put('/cart', requireCustomer, perMin(120), async (req, res) => {
  const { items } = validate(z.object({ items: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(999) })).max(200) }).strict(), req.body);
  await tx(async (c) => {
    await c.query('DELETE FROM cart_items WHERE customer_id = $1', [req.customer.id]);
    if (items.length) await c.query(`INSERT INTO cart_items (customer_id, product_id, quantity)
        SELECT $1, x.pid, x.q FROM unnest($2::uuid[], $3::int[]) AS x(pid, q) JOIN products p ON p.id = x.pid ON CONFLICT DO NOTHING`,
    [req.customer.id, items.map((i) => i.productId), items.map((i) => i.quantity)]);
  });
  res.json({ ok: true });
});

// ---------------- notifications ----------------
const AUDIENCE = `(n.audience = 'all'
  OR (n.audience = 'customer' AND n.customer_id = $1)
  OR (n.audience = 'active_30d' AND cu.last_active_at >= n.sent_at - interval '30 days')
  OR (n.audience = 'new_users' AND cu.created_at >= n.sent_at - interval '30 days'))
  AND n.sent_at >= cu.created_at - interval '14 days'`;
const APP_TYPE = { discount: 'offer', offer: 'offer', recommendation: 'recommendation', order: 'order', system: 'system' };
function ago(d) {
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} mins ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hours ago`;
  if (s < 172800) return 'Yesterday';
  return `${Math.floor(s / 86400)} days ago`;
}
router.get('/notifications', requireCustomer, async (req, res) => {
  const rows = await many(`SELECT n.*, (r.read_at IS NOT NULL) AS is_read FROM notifications n
      JOIN customers cu ON cu.id = $1 LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.customer_id = $1
     WHERE ${AUDIENCE} ORDER BY n.sent_at DESC LIMIT 50`, [req.customer.id]);
  res.set('X-Unread-Count', String(rows.filter((r) => !r.is_read).length));
  res.json(rows.map((n) => ({ id: n.id, title: n.title, message: n.message, type: APP_TYPE[n.type] || 'system', read: n.is_read, timestamp: ago(n.sent_at), sentAt: n.sent_at })));
});
router.post('/notifications/read-all', requireCustomer, async (req, res) => {
  await query(`INSERT INTO notification_reads (notification_id, customer_id) SELECT n.id, $1 FROM notifications n JOIN customers cu ON cu.id = $1
      WHERE ${AUDIENCE} ON CONFLICT DO NOTHING`, [req.customer.id]);
  res.json({ ok: true });
});
router.post('/notifications/:id/read', requireCustomer, async (req, res) => {
  if (isUuid(req.params.id)) await query(`INSERT INTO notification_reads (notification_id, customer_id) SELECT n.id, $1 FROM notifications n JOIN customers cu ON cu.id = $1
      WHERE n.id = $2 AND ${AUDIENCE} ON CONFLICT DO NOTHING`, [req.customer.id, req.params.id]);
  res.json({ ok: true });
});

export default router;
