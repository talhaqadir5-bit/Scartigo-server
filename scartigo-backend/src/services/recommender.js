// Scartigo recommendation engine (hybrid).
//
//  1. Behaviour profile  – every shopper action is an event (view 2, search 1, scan 3, wishlist 3, cart 4, purchase 5)
//                          with exponential time decay (half-life 14 days) -> product affinity + category affinity.
//  2. Item-to-item model – precomputed product_similarity = 0.6 × collaborative filtering (cosine similarity of
//                          "shoppers who bought/carted/wishlisted X also … Y") + 0.4 × content similarity
//                          (same brand, shared ingredients, similar name, similar price) — refreshed by a job.
//  3. Ranking            – neighbours of what you engaged with + your favourite categories + popularity/trending
//                          + live discounts + rating, minus things you bought in the last 2 days, plus "buy again"
//                          for staples, then diversified (max 2 per brand, half the list per category).
//  4. Cold start         – trending + popular + discounted products.
import { pool, many, one } from '../db/pool.js';
import { liveOffers } from '../lib/pricing.js';
import { PRODUCT_COLS, PRODUCT_FROM, appProduct } from '../lib/products.js';

export const EVENT_WEIGHTS = { productPurchased: 5, productAddedToCart: 4, wishlistAdded: 3, productScanned: 3, productViewed: 2, productSearched: 1, categoryViewed: 1 };
const HALF_LIFE_DAYS = 14;
const decay = (createdAt) => 0.5 ** ((Date.now() - new Date(createdAt)) / 86400000 / HALF_LIFE_DAYS);
const norm = (map) => { const m = Math.max(0, ...map.values()); return (k) => (m > 0 ? (map.get(k) || 0) / m : 0); };

// ---------------------------------------------------------------- offline jobs
export async function refreshProductStats() {
  await pool.query(`
    INSERT INTO product_stats (product_id, units_30d, orders_30d, scans_30d, views_30d, popularity, trending, refreshed_at)
    SELECT p.id, coalesce(u.units, 0), coalesce(u.orders, 0), coalesce(s.n, 0), coalesce(v.n, 0),
           ln(1 + coalesce(u.units, 0)) * 3 + ln(1 + coalesce(u.orders, 0)) * 2 + ln(1 + coalesce(s.n, 0)) * 1.5 + ln(1 + coalesce(v.n, 0))
             + (p.rating * p.rating_count / (p.rating_count + 10.0)) * 0.6,
           coalesce(u.units_7d, 0)::real / (coalesce(u.units, 0) / 4.0 + 1),
           now()
      FROM products p
      LEFT JOIN (SELECT oi.product_id, sum(oi.quantity) units, count(DISTINCT o.id) orders,
                        sum(oi.quantity) FILTER (WHERE o.created_at >= now() - interval '7 days') units_7d
                   FROM order_items oi JOIN orders o ON o.id = oi.order_id
                  WHERE o.payment_status = 'paid' AND o.created_at >= now() - interval '30 days' GROUP BY 1) u ON u.product_id = p.id
      LEFT JOIN (SELECT product_id, count(*) n FROM scans WHERE created_at >= now() - interval '30 days' AND product_id IS NOT NULL GROUP BY 1) s ON s.product_id = p.id
      LEFT JOIN (SELECT product_id, count(*) n FROM interaction_events WHERE type = 'productViewed' AND created_at >= now() - interval '30 days' GROUP BY 1) v ON v.product_id = p.id
    ON CONFLICT (product_id) DO UPDATE SET units_30d = EXCLUDED.units_30d, orders_30d = EXCLUDED.orders_30d, scans_30d = EXCLUDED.scans_30d,
      views_30d = EXCLUDED.views_30d, popularity = EXCLUDED.popularity, trending = EXCLUDED.trending, refreshed_at = now()`);
}

const tokens = (s) => new Set(String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').split(/[^a-z]+/).filter((w) => w.length > 2 && !STOP.has(w)));
const STOP = new Set(['and', 'the', 'with', 'for', 'from', 'contains', 'natural', 'flavour', 'flavor', 'added', 'acid', 'agent', 'pack', 'new']);
const jaccard = (a, b) => { if (!a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); };

export async function refreshSimilarity({ topN = 30 } = {}) {
  // 1) collaborative filtering: baskets = each shopper's set of purchased / carted / wishlisted products (180 days)
  const cf = await many(`
    WITH baskets AS (
      SELECT DISTINCT o.customer_id AS b, oi.product_id AS p FROM orders o JOIN order_items oi ON oi.order_id = o.id
       WHERE o.payment_status = 'paid' AND o.created_at >= now() - interval '180 days' AND oi.product_id IS NOT NULL AND o.customer_id IS NOT NULL
      UNION
      SELECT DISTINCT customer_id, product_id FROM interaction_events
       WHERE type IN ('productAddedToCart','wishlistAdded') AND product_id IS NOT NULL AND created_at >= now() - interval '180 days'
    ), cnt AS (SELECT p, count(*) n FROM baskets GROUP BY p),
    pairs AS (SELECT a.p x, b.p y, count(*) co FROM baskets a JOIN baskets b ON a.b = b.b AND a.p <> b.p GROUP BY 1, 2 HAVING count(*) >= 2)
    SELECT x, y, (co / sqrt(cx.n * cy.n))::real AS s FROM pairs JOIN cnt cx ON cx.p = x JOIN cnt cy ON cy.p = y`);
  const cfMap = new Map();
  for (const r of cf) { if (!cfMap.has(r.x)) cfMap.set(r.x, new Map()); cfMap.get(r.x).set(r.y, r.s); }

  // 2) content similarity inside each category
  const prods = await many('SELECT id, category_id, brand, name, ingredients, price FROM products');
  const byCat = new Map();
  for (const p of prods) {
    p.ing = tokens((p.ingredients || []).join(' ')); p.nm = tokens(p.name); p.br = (p.brand || '').toLowerCase();
    if (!byCat.has(p.category_id)) byCat.set(p.category_id, []);
    byCat.get(p.category_id).push(p);
  }
  const rows = [];
  for (const group of byCat.values()) {
    for (const a of group) {
      const scored = [];
      for (const b of group) {
        if (a === b) continue;
        const price = 1 - Math.min(1, Math.abs(Math.log((Number(a.price) + 1) / (Number(b.price) + 1))));
        const content = 0.30 * (a.br === b.br ? 1 : 0) + 0.30 * jaccard(a.ing, b.ing) + 0.25 * jaccard(a.nm, b.nm) + 0.15 * price;
        const c = cfMap.get(a.id)?.get(b.id) || 0;
        scored.push([b.id, 0.6 * Math.min(1, c * 2) + 0.4 * content, c, content]);
      }
      // cross-category collaborative neighbours (e.g. bread -> butter)
      for (const [bid, c] of cfMap.get(a.id) || []) if (!group.some((g) => g.id === bid)) scored.push([bid, 0.6 * Math.min(1, c * 2), c, 0]);
      scored.sort((x, y) => y[1] - x[1]);
      for (const s of scored.slice(0, topN)) if (s[1] > 0.02) rows.push([a.id, ...s]);
    }
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM product_similarity');
    for (let i = 0; i < rows.length; i += 5000) {
      const chunk = rows.slice(i, i + 5000);
      await client.query(`INSERT INTO product_similarity (product_id, similar_id, score, cf_score, content_score)
        SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::real[], $4::real[], $5::real[]) ON CONFLICT DO NOTHING`,
        [chunk.map((r) => r[0]), chunk.map((r) => r[1]), chunk.map((r) => r[2]), chunk.map((r) => r[3]), chunk.map((r) => r[4])]);
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  return rows.length;
}

export async function refreshAll() {
  const t = Date.now();
  await refreshProductStats();
  const n = await refreshSimilarity();
  return { pairs: n, ms: Date.now() - t };
}

// ---------------------------------------------------------------- online ranking
const AVAILABLE = 'p.available AND p.stock > 0 AND c.active';

async function loadProducts(ids, offers) {
  if (!ids.length) return new Map();
  const rows = await many(`SELECT ${PRODUCT_COLS}, coalesce(ps.popularity, 0) AS popularity, coalesce(ps.trending, 0) AS trending
      FROM ${PRODUCT_FROM} LEFT JOIN product_stats ps ON ps.product_id = p.id WHERE p.id = ANY($1::uuid[]) AND ${AVAILABLE}`, [ids]);
  return new Map(rows.map((r) => [r.id, { row: r, product: appProduct(r, offers) }]));
}

function diversify(ranked, limit) {
  const out = []; const brands = new Map(); const cats = new Map();
  const catCap = Math.max(2, Math.ceil(limit / 2));
  for (const r of ranked) {
    const b = r.row.brand.toLowerCase(); const c = r.row.category_slug;
    if ((brands.get(b) || 0) >= 2 || (cats.get(c) || 0) >= catCap) continue;
    out.push(r); brands.set(b, (brands.get(b) || 0) + 1); cats.set(c, (cats.get(c) || 0) + 1);
    if (out.length >= limit) return out;
  }
  for (const r of ranked) { if (out.length >= limit) break; if (!out.includes(r)) out.push(r); }
  return out;
}

export async function popular(limit = 10, { category } = {}) {
  const offers = await liveOffers();
  const params = [limit];
  const w = category ? (params.push(category), 'AND c.slug = $2') : '';
  const rows = await many(`SELECT ${PRODUCT_COLS} FROM ${PRODUCT_FROM} LEFT JOIN product_stats ps ON ps.product_id = p.id
      WHERE ${AVAILABLE} ${w} ORDER BY coalesce(ps.popularity, 0) DESC, p.rating_count DESC, p.rating DESC LIMIT $1`, params);
  return rows.map((r) => appProduct(r, offers));
}

export async function recommendFor(customerId, limit = 6, { excludeIds = [] } = {}) {
  const offers = await liveOffers();
  const events = customerId ? await many(
    `SELECT e.type, e.product_id, coalesce(e.category_slug, c.slug) AS category, e.search_query, e.created_at
       FROM interaction_events e LEFT JOIN products p ON p.id = e.product_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE e.customer_id = $1 AND e.created_at >= now() - interval '120 days' ORDER BY e.created_at DESC LIMIT 800`, [customerId]) : [];

  const prodAff = new Map(); const catAff = new Map(); const bought = new Map();
  const searches = [];
  for (const e of events) {
    const w = (EVENT_WEIGHTS[e.type] || 1) * decay(e.created_at);
    if (e.product_id) prodAff.set(e.product_id, (prodAff.get(e.product_id) || 0) + w);
    if (e.category) catAff.set(e.category, (catAff.get(e.category) || 0) + w);
    if (e.type === 'productPurchased' && e.product_id) {
      const b = bought.get(e.product_id) || { n: 0, last: 0 };
      b.n++; b.last = Math.max(b.last, +new Date(e.created_at)); bought.set(e.product_id, b);
    }
    if (e.type === 'productSearched' && e.search_query && searches.length < 8) searches.push([e.search_query, w]);
  }
  // searches -> best matching products count as weak interest
  for (const [q, w] of searches) {
    const hits = await many(`SELECT p.id FROM products p WHERE p.search_vector @@ websearch_to_tsquery('simple', $1) ORDER BY ts_rank(p.search_vector, websearch_to_tsquery('simple', $1)) DESC LIMIT 3`, [q]);
    for (const h of hits) prodAff.set(h.id, (prodAff.get(h.id) || 0) + w);
  }

  const seeds = [...prodAff.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
  const neighbour = new Map(); const because = new Map();
  if (seeds.length) {
    const sims = await many('SELECT product_id, similar_id, score FROM product_similarity WHERE product_id = ANY($1::uuid[])', [seeds.map((s) => s[0])]);
    const seedW = new Map(seeds);
    for (const s of sims) {
      const v = seedW.get(s.product_id) * s.score;
      neighbour.set(s.similar_id, (neighbour.get(s.similar_id) || 0) + v);
      if (!because.has(s.similar_id) || because.get(s.similar_id)[1] < v) because.set(s.similar_id, [s.product_id, v]);
    }
  }
  const topCats = [...catAff.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map((c) => c[0]);
  const catCands = topCats.length ? await many(`SELECT p.id FROM ${PRODUCT_FROM} LEFT JOIN product_stats ps ON ps.product_id = p.id
      WHERE ${AVAILABLE} AND c.slug = ANY($1) ORDER BY coalesce(ps.popularity,0) DESC LIMIT 60`, [topCats]) : [];
  const trend = await many(`SELECT p.id FROM ${PRODUCT_FROM} JOIN product_stats ps ON ps.product_id = p.id WHERE ${AVAILABLE}
      ORDER BY ps.popularity + ps.trending * 2 DESC LIMIT 40`);
  const deals = await many(`SELECT p.id FROM ${PRODUCT_FROM} LEFT JOIN product_stats ps ON ps.product_id = p.id
      WHERE ${AVAILABLE} AND p.discount_percentage > 0 ORDER BY coalesce(ps.popularity,0) DESC LIMIT 20`);

  const candIds = new Set([...neighbour.keys(), ...catCands.map((r) => r.id), ...trend.map((r) => r.id), ...deals.map((r) => r.id), ...bought.keys()]);
  for (const id of excludeIds) candIds.delete(id);
  const prods = await loadProducts([...candIds], offers);
  const popMap = new Map([...prods].map(([id, p]) => [id, Number(p.row.popularity) + Number(p.row.trending)]));
  const nN = norm(neighbour), nC = norm(catAff), nP = norm(popMap);
  const names = new Map();
  if (because.size) for (const r of await many('SELECT id, name FROM products WHERE id = ANY($1::uuid[])', [[...new Set([...because.values()].map((b) => b[0]))]])) names.set(r.id, r.name);

  const ranked = [];
  for (const [id, p] of prods) {
    const b = bought.get(id);
    let score = 1.0 * nN(id) + 0.6 * nC(p.row.category_slug) + 0.35 * nP(id) + 0.15 * Math.min(1, p.product.discountPercentage / 30)
      + 0.1 * Math.max(0, (Number(p.row.rating) - 3) / 2);
    let reason = 'Trending at Scartigo';
    if (b) {
      const days = (Date.now() - b.last) / 86400000;
      if (days < 2) score *= 0.3; else if (b.n >= 2) { score += 0.3; reason = 'Buy it again'; }
    }
    if (nN(id) > 0.05 && because.has(id)) reason = `Because you liked ${names.get(because.get(id)[0]) || 'similar items'}`;
    else if (nC(p.row.category_slug) > 0.3 && reason === 'Trending at Scartigo') reason = `Popular in ${p.row.category_name}`;
    else if (p.product.discountPercentage > 0 && reason === 'Trending at Scartigo') reason = `${p.product.discountPercentage}% off today`;
    ranked.push({ ...p, score, reason });
  }
  ranked.sort((a, b) => b.score - a.score);
  const picked = diversify(ranked, limit);
  if (picked.length < limit) {   // tiny catalogue / brand-new shopper
    const extra = await popular(limit * 2);
    for (const x of extra) if (picked.length < limit && !picked.some((p) => p.product.id === x.id) && !excludeIds.includes(x.id)) picked.push({ product: x, reason: 'Popular right now' });
  }
  return picked.map((p) => ({ ...p.product, recommendationReason: p.reason, score: p.score !== undefined ? Math.round(p.score * 1000) / 1000 : undefined }));
}

export async function similarTo(productId, limit = 8) {
  const offers = await liveOffers();
  let rows = await many(`SELECT ${PRODUCT_COLS} FROM product_similarity s JOIN products p ON p.id = s.similar_id JOIN categories c ON c.id = p.category_id
      WHERE s.product_id = $1 AND ${AVAILABLE} ORDER BY s.score DESC LIMIT $2`, [productId, limit]);
  if (rows.length < limit) {
    const base = await one('SELECT category_id, price FROM products WHERE id = $1', [productId]);
    if (base) {
      const more = await many(`SELECT ${PRODUCT_COLS} FROM ${PRODUCT_FROM} LEFT JOIN product_stats ps ON ps.product_id = p.id
          WHERE p.category_id = $1 AND p.id <> $2 AND NOT (p.id = ANY($3::uuid[])) AND ${AVAILABLE}
          ORDER BY abs(ln((p.price + 1) / ($4::numeric + 1))) + 0.0 ASC, coalesce(ps.popularity,0) DESC LIMIT $5`,
        [base.category_id, productId, rows.map((r) => r.id), base.price, limit - rows.length]);
      rows = rows.concat(more);
    }
  }
  return rows.map((r) => appProduct(r, offers));
}

export async function boughtTogether(productIds, limit = 6) {
  if (!productIds.length) return [];
  const offers = await liveOffers();
  const rows = await many(`SELECT ${PRODUCT_COLS}, sum(s.cf_score + s.score * 0.2) AS sc FROM product_similarity s
      JOIN products p ON p.id = s.similar_id JOIN categories c ON c.id = p.category_id
     WHERE s.product_id = ANY($1::uuid[]) AND NOT (s.similar_id = ANY($1::uuid[])) AND ${AVAILABLE}
     GROUP BY p.id, c.id ORDER BY sc DESC LIMIT $2`, [productIds, limit]);
  return rows.map((r) => appProduct(r, offers));
}
