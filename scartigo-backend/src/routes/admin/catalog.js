// Admin: products, categories, offers, inventory. Same endpoints and payloads as the original admin API.
import { Router } from 'express';
import { z } from 'zod';
import { one, many, query, tx } from '../../db/pool.js';
import { requirePerm } from '../../middleware/staffAuth.js';
import { HttpError, validate, qs, pageOf, paged, likeEsc } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { PRODUCT_COLS, PRODUCT_FROM, adminProduct } from '../../lib/products.js';
import { invalidateOffers } from '../../lib/pricing.js';

const router = Router();
const safeUrl = z.string().max(500).refine((v) => v === '' || /^https:\/\//.test(v) || v.startsWith('/'), 'Use an https:// link');
const dirOf = (req) => (req.query.dir === 'asc' ? 'ASC' : 'DESC');
const fieldErr = (path, message) => new HttpError(422, 'Please check the highlighted fields.', [{ path, message }]);

// ======================= products =======================
const productSchema = z.object({
  name: z.string().trim().min(2).max(100),
  brand: z.string().trim().min(1).max(60),
  category: z.string().trim().min(1).max(60),
  description: z.string().trim().max(1000).default(''),
  ingredients: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
  price: z.coerce.number().min(0).max(1_000_000),
  discountPercentage: z.coerce.number().min(0).max(90).default(0),
  image: safeUrl.default(''),
  barcode: z.string().trim().regex(/^[0-9A-Za-z-]{4,32}$/, 'Use 4–32 letters, numbers or dashes'),
  stock: z.coerce.number().int().min(0).max(1_000_000).default(0),
  lowStockThreshold: z.coerce.number().int().min(0).max(100000).default(10),
  available: z.boolean().default(true),
}).strict();

const PRODUCT_SORT = { createdAt: 'p.created_at', name: 'p.name', price: 'p.price', stock: 'p.stock', category: 'c.name' };

router.get('/products', requirePerm('products:read'), async (req, res) => {
  const where = []; const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  const q = qs(req.query.q).trim();
  if (q) { params.push(likeEsc(q)); const i = params.length; where.push(`(p.name ILIKE $${i} OR p.brand ILIKE $${i} OR p.barcode ILIKE $${i} OR c.name ILIKE $${i})`); }
  if (qs(req.query.category)) add('c.name = ?', qs(req.query.category));
  const stock = qs(req.query.stock);
  if (stock === 'low') where.push('p.stock <= p.low_stock_threshold');
  if (stock === 'out') where.push('p.stock = 0');
  const sort = PRODUCT_SORT[qs(req.query.sort)] || 'p.created_at';
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const all = req.query.all === '1';
  const pg = all ? { page: 1, limit: 5000, offset: 0 } : pageOf(req);
  const rows = await many(`SELECT ${PRODUCT_COLS}, count(*) OVER() AS total_count FROM ${PRODUCT_FROM} ${w}
    ORDER BY ${sort} ${dirOf(req)}, p.id LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
  const total = rows[0]?.total_count || (pg.offset ? Number((await one(`SELECT count(*) n FROM ${PRODUCT_FROM} ${w}`, params)).n) : 0);
  res.json(all ? { items: rows.map(adminProduct), total, page: 1, limit: rows.length } : paged(rows.map(adminProduct), total, pg));
});

const getProduct = (id) => one(`SELECT ${PRODUCT_COLS} FROM ${PRODUCT_FROM} WHERE p.id = $1`, [id]);
router.get('/products/:id', requirePerm('products:read'), async (req, res) => {
  const p = await getProduct(req.params.id);
  if (!p) throw new HttpError(404, 'Product not found.');
  res.json(adminProduct(p));
});

async function categoryIdByName(name) {
  const c = await one('SELECT id FROM categories WHERE lower(name) = lower($1)', [name]);
  if (!c) throw fieldErr('category', 'Choose an existing category');
  return c.id;
}
async function assertBarcodeFree(barcode, id) {
  if (await one('SELECT 1 FROM products WHERE barcode = $1 AND id IS DISTINCT FROM $2', [barcode, id || null]))
    throw fieldErr('barcode', 'This barcode is already used by another product');
}
const COLMAP = { name: 'name', brand: 'brand', description: 'description', ingredients: 'ingredients', price: 'price', discountPercentage: 'discount_percentage',
  image: 'image', barcode: 'barcode', stock: 'stock', lowStockThreshold: 'low_stock_threshold', available: 'available' };

router.post('/products', requirePerm('products:write'), async (req, res) => {
  const d = validate(productSchema, req.body);
  await assertBarcodeFree(d.barcode);
  const categoryId = await categoryIdByName(d.category);
  const row = await tx(async (c) => {
    const p = await c.one(
      `INSERT INTO products (name, brand, category_id, description, ingredients, price, discount_percentage, image, barcode, stock, low_stock_threshold, available, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'admin') RETURNING id`,
      [d.name, d.brand, categoryId, d.description, d.ingredients, d.price, d.discountPercentage, d.image, d.barcode, d.stock, d.lowStockThreshold, d.available]);
    if (d.stock > 0) await c.query(`INSERT INTO stock_movements (product_id, product_name, delta, reason, before_qty, after_qty, by_name) VALUES ($1,$2,$3,'restock',0,$3,$4)`,
      [p.id, d.name, d.stock, req.user.name]);
    return p;
  });
  await audit(req, 'products.create', d.name);
  res.status(201).json(adminProduct(await getProduct(row.id)));
});

router.patch('/products/:id', requirePerm('products:write'), async (req, res) => {
  const existing = await getProduct(req.params.id);
  if (!existing) throw new HttpError(404, 'Product not found.');
  const d = validate(productSchema.partial(), req.body);
  if (d.barcode) await assertBarcodeFree(d.barcode, existing.id);
  const sets = []; const params = [existing.id];
  for (const [k, col] of Object.entries(COLMAP)) if (d[k] !== undefined) { params.push(d[k]); sets.push(`${col} = $${params.length}`); }
  if (d.category !== undefined) { params.push(await categoryIdByName(d.category)); sets.push(`category_id = $${params.length}`); }
  if (sets.length) {
    await tx(async (c) => {
      await c.query(`UPDATE products SET ${sets.join(', ')} WHERE id = $1`, params);
      if (d.stock !== undefined && d.stock !== existing.stock)   // keep the movement history complete
        await c.query(`INSERT INTO stock_movements (product_id, product_name, delta, reason, before_qty, after_qty, by_name) VALUES ($1,$2,$3,'correction',$4,$5,$6)`,
          [existing.id, d.name || existing.name, d.stock - existing.stock, existing.stock, d.stock, req.user.name]);
    });
  }
  await audit(req, 'products.update', d.name || existing.name, { fields: Object.keys(d) });
  res.json(adminProduct(await getProduct(existing.id)));
});

router.delete('/products/:id', requirePerm('products:delete'), async (req, res) => {
  const p = await one('DELETE FROM products WHERE id = $1 RETURNING name', [req.params.id]);
  if (!p) throw new HttpError(404, 'Product not found.');
  await audit(req, 'products.delete', p.name);
  res.json({ ok: true });
});

// ======================= categories =======================
const catSchema = z.object({
  name: z.string().trim().min(2).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #FF9E20').default('#FF9E20'),
  description: z.string().trim().max(200).default(''),
  active: z.boolean().default(true),
}).strict();
const catOut = (c) => ({ id: c.id, name: c.name, slug: c.slug, color: c.color, icon: c.icon, description: c.description, active: c.active,
  productCount: c.product_count, createdAt: c.created_at, updatedAt: c.updated_at });
const CAT_SELECT = `SELECT c.*, (SELECT count(*) FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c`;
const slugify = (s) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'category';

router.get('/categories', requirePerm('categories:read'), async (req, res) => {
  const q = qs(req.query.q).trim(); const params = [];
  const w = q ? (params.push(likeEsc(q)), 'WHERE c.name ILIKE $1') : '';
  const sort = qs(req.query.sort) === 'name' ? 'c.name' : 'c.created_at';
  const rows = await many(`${CAT_SELECT} ${w} ORDER BY ${sort} ${dirOf(req)}`, params);
  if (req.query.all === '1') return res.json({ items: rows.map(catOut), total: rows.length, page: 1, limit: rows.length });
  const pg = pageOf(req);
  res.json(paged(rows.slice(pg.offset, pg.offset + pg.limit).map(catOut), rows.length, pg));
});
router.get('/categories/:id', requirePerm('categories:read'), async (req, res) => {
  const c = await one(`${CAT_SELECT} WHERE c.id = $1`, [req.params.id]);
  if (!c) throw new HttpError(404, 'Category not found.');
  res.json(catOut(c));
});
async function assertCatName(name, id) {
  if (await one('SELECT 1 FROM categories WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2', [name, id || null]))
    throw fieldErr('name', 'A category with this name already exists');
}
router.post('/categories', requirePerm('categories:write'), async (req, res) => {
  const d = validate(catSchema, req.body);
  await assertCatName(d.name);
  let slug = slugify(d.name);
  if (await one('SELECT 1 FROM categories WHERE slug = $1', [slug])) slug = `${slug.slice(0, 33)}_${Date.now().toString(36).slice(-6)}`;
  const c = await one(`INSERT INTO categories (slug, name, color, description, active) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [slug, d.name, d.color, d.description, d.active]);
  await audit(req, 'categories.create', d.name);
  res.status(201).json(catOut(await one(`${CAT_SELECT} WHERE c.id = $1`, [c.id])));
});
router.patch('/categories/:id', requirePerm('categories:write'), async (req, res) => {
  const d = validate(catSchema.partial(), req.body);
  const cur = await one('SELECT * FROM categories WHERE id = $1', [req.params.id]);
  if (!cur) throw new HttpError(404, 'Category not found.');
  if (d.name) await assertCatName(d.name, cur.id);
  const n = { ...cur, ...d };
  // the slug is the app's stable id, so it is kept when the display name changes
  await query('UPDATE categories SET name=$2, color=$3, description=$4, active=$5 WHERE id=$1', [cur.id, n.name, n.color, n.description, n.active]);
  if (d.name && d.name !== cur.name) await query('UPDATE offers SET category = $2 WHERE lower(category) = lower($1)', [cur.name, d.name]);
  await audit(req, 'categories.update', n.name, { fields: Object.keys(d) });
  res.json(catOut(await one(`${CAT_SELECT} WHERE c.id = $1`, [cur.id])));
});
router.delete('/categories/:id', requirePerm('categories:write'), async (req, res) => {
  const c = await one(`${CAT_SELECT} WHERE c.id = $1`, [req.params.id]);
  if (!c) throw new HttpError(404, 'Category not found.');
  if (c.product_count > 0) throw new HttpError(409, `Move or delete the ${c.product_count} products in “${c.name}” first.`);
  await query('DELETE FROM categories WHERE id = $1', [c.id]);
  await audit(req, 'categories.delete', c.name);
  res.json({ ok: true });
});

// ======================= offers =======================
const offerBase = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).default(''),
  type: z.enum(['percentage', 'flat']),
  value: z.coerce.number().min(0).max(1_000_000),
  category: z.string().trim().max(60).default(''),
  startsAt: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date'),
  endsAt: z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date'),
  active: z.boolean().default(true),
}).strict();
const offerCreate = offerBase
  .refine((o) => o.type !== 'percentage' || o.value <= 90, { path: ['value'], message: 'Percentage must be 90 or less' })
  .refine((o) => new Date(o.endsAt) >= new Date(o.startsAt), { path: ['endsAt'], message: 'End date must be after the start date' });
const offerOut = (o) => ({ id: o.id, name: o.name, description: o.description, type: o.type, value: Number(o.value), category: o.category,
  startsAt: o.starts_at, endsAt: o.ends_at, active: o.active, createdAt: o.created_at, updatedAt: o.updated_at });
const OFFER_SORT = { createdAt: 'created_at', name: 'name', startsAt: 'starts_at', endsAt: 'ends_at' };

router.get('/offers', requirePerm('offers:read'), async (req, res) => {
  const q = qs(req.query.q).trim(); const params = [];
  const w = q ? (params.push(likeEsc(q)), 'WHERE name ILIKE $1 OR category ILIKE $1') : '';
  const pg = req.query.all === '1' ? { page: 1, limit: 1000, offset: 0 } : pageOf(req);
  const rows = await many(`SELECT *, count(*) OVER() AS total_count FROM offers ${w} ORDER BY ${OFFER_SORT[qs(req.query.sort)] || 'created_at'} ${dirOf(req)} LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
  res.json(paged(rows.map(offerOut), rows[0]?.total_count || 0, pg));
});
router.get('/offers/:id', requirePerm('offers:read'), async (req, res) => {
  const o = await one('SELECT * FROM offers WHERE id = $1', [req.params.id]);
  if (!o) throw new HttpError(404, 'Offer not found.');
  res.json(offerOut(o));
});
async function assertOfferCategory(cat) {
  if (cat && !(await one('SELECT 1 FROM categories WHERE lower(name) = lower($1)', [cat]))) throw fieldErr('category', 'Use an existing category name, or leave blank for all products');
}
router.post('/offers', requirePerm('offers:write'), async (req, res) => {
  const d = validate(offerCreate, req.body);
  await assertOfferCategory(d.category);
  const o = await one(`INSERT INTO offers (name, description, type, value, category, starts_at, ends_at, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [d.name, d.description, d.type, d.value, d.category, d.startsAt, d.endsAt, d.active]);
  invalidateOffers();
  await audit(req, 'offers.create', d.name);
  res.status(201).json(offerOut(o));
});
router.patch('/offers/:id', requirePerm('offers:write'), async (req, res) => {
  const d = validate(offerBase.partial(), req.body);
  const cur = await one('SELECT * FROM offers WHERE id = $1', [req.params.id]);
  if (!cur) throw new HttpError(404, 'Offer not found.');
  if (d.category !== undefined) await assertOfferCategory(d.category);
  const n = { type: cur.type, value: Number(cur.value), startsAt: cur.starts_at, endsAt: cur.ends_at, ...d };
  if (n.type === 'percentage' && n.value > 90) throw fieldErr('value', 'Percentage must be 90 or less');
  if (new Date(n.endsAt) < new Date(n.startsAt)) throw fieldErr('endsAt', 'End date must be after the start date');
  const o = await one(`UPDATE offers SET name=COALESCE($2,name), description=COALESCE($3,description), type=$4, value=$5, category=COALESCE($6,category),
      starts_at=$7, ends_at=$8, active=COALESCE($9,active) WHERE id=$1 RETURNING *`,
    [cur.id, d.name ?? null, d.description ?? null, n.type, n.value, d.category ?? null, n.startsAt, n.endsAt, d.active ?? null]);
  invalidateOffers();
  await audit(req, 'offers.update', o.name, { fields: Object.keys(d) });
  res.json(offerOut(o));
});
router.delete('/offers/:id', requirePerm('offers:write'), async (req, res) => {
  const o = await one('DELETE FROM offers WHERE id = $1 RETURNING name', [req.params.id]);
  if (!o) throw new HttpError(404, 'Offer not found.');
  invalidateOffers();
  await audit(req, 'offers.delete', o.name);
  res.json({ ok: true });
});

// ======================= inventory =======================
const STATE = `CASE WHEN p.stock = 0 THEN 'out' WHEN p.stock <= p.low_stock_threshold THEN 'low' ELSE 'ok' END`;
router.get('/inventory', requirePerm('inventory:read'), async (req, res) => {
  const where = []; const params = [];
  const status = qs(req.query.status);
  if (['ok', 'low', 'out'].includes(status)) { params.push(status); where.push(`${STATE} = $${params.length}`); }
  const q = qs(req.query.q).trim();
  if (q) { params.push(likeEsc(q)); where.push(`(p.name ILIKE $${params.length} OR p.brand ILIKE $${params.length} OR p.barcode ILIKE $${params.length})`); }
  const pg = pageOf(req);
  const rows = await many(`SELECT p.id, p.name, p.brand, c.name AS category, p.barcode, p.stock, p.low_stock_threshold, ${STATE} AS state, count(*) OVER() AS total_count
      FROM ${PRODUCT_FROM} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.stock ASC, p.name LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
  const s = await one(`SELECT count(*) total, count(*) FILTER (WHERE stock > 0 AND stock <= low_stock_threshold) low,
      count(*) FILTER (WHERE stock = 0) out, coalesce(sum(stock),0) units FROM products`);
  res.json({
    ...paged(rows.map((r) => ({ id: r.id, name: r.name, brand: r.brand, category: r.category, barcode: r.barcode, stock: r.stock, lowStockThreshold: r.low_stock_threshold, state: r.state })),
      rows[0]?.total_count || 0, pg),
    summary: { total: s.total, low: s.low, out: s.out, units: s.units },
  });
});

router.post('/inventory/:id/adjust', requirePerm('inventory:write'), async (req, res) => {
  const { delta, reason } = validate(z.object({
    delta: z.coerce.number().int().min(-100000).max(100000).refine((n) => n !== 0, 'Enter a non-zero amount'),
    reason: z.enum(['restock', 'damaged', 'expired', 'correction', 'returned']),
  }).strict(), req.body);
  const out = await tx(async (c) => {
    const p = await c.one('SELECT id, name, stock FROM products WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!p) throw new HttpError(404, 'Product not found.');
    if (p.stock + delta < 0) throw new HttpError(422, 'Stock cannot go below zero.', [{ path: 'delta', message: `Only ${p.stock} in stock` }]);
    await c.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [p.id, delta]);
    await c.query(`INSERT INTO stock_movements (product_id, product_name, delta, reason, before_qty, after_qty, by_name) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [p.id, p.name, delta, reason, p.stock, p.stock + delta, req.user.name]);
    return p;
  });
  await audit(req, 'inventory.adjust', out.name, { delta, reason });
  res.json({ ok: true, stock: out.stock + delta });
});

router.get('/inventory/movements', requirePerm('inventory:read'), async (req, res) => {
  const pg = pageOf(req);
  const rows = await many(`SELECT *, count(*) OVER() AS total_count FROM stock_movements ORDER BY created_at DESC, id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`);
  res.json(paged(rows.map((m) => ({ id: String(m.id), productId: m.product_id, productName: m.product_name, delta: m.delta, reason: m.reason,
    before: m.before_qty, after: m.after_qty, by: m.by_name, orderId: m.order_id, createdAt: m.created_at })), rows[0]?.total_count || 0, pg));
});

export default router;
