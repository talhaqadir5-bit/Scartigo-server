// Seeds the database.
//  * Always: store settings, AI config, the first Super Admin, the 8 categories and the real product catalogue
//    (db/seed-data/products.json — real barcodes, names, brands, ingredients and photos from Open Food Facts).
//  * When SEED_DEMO is not "false": demo shoppers with realistic behaviour (orders, scans, events, reviews,
//    wishlists, AI chats) so the dashboard, analytics and the recommendation engine have data from day one.
// Usage: npm run seed  |  npm run db:reset (drops everything first; refused in production)
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { pool, one } from './pool.js';
import { migrate } from './migrate.js';
import { hashPassword, randomPassword } from '../lib/security.js';
import { refreshAll } from '../services/recommender.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DAY = 86400000;

// deterministic PRNG so every fresh install gets the same demo data
let s0 = 20261215;
const rand = () => { s0 |= 0; s0 = (s0 + 0x6d2b79f5) | 0; let t = Math.imul(s0 ^ (s0 >>> 15), 1 | s0); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rnd = (a, b) => Math.floor(rand() * (b - a + 1)) + a;
const pick = (a) => a[Math.floor(rand() * a.length)];
const weighted = (items, w) => { const total = w.reduce((s, x) => s + x, 0); let r = rand() * total; for (let i = 0; i < items.length; i++) { r -= w[i]; if (r <= 0) return items[i]; } return items[items.length - 1]; };

const ICONS = { beverages: 'local-cafe', snacks: 'fastfood', dairy: 'local-drink', bakery: 'bakery-dining', grocery: 'shopping-basket', personal_care: 'spa', household: 'cleaning-services', frozen: 'ac-unit' };
const FIRST = ['Muhammad', 'Ayesha', 'Hamza', 'Fatima', 'Usman', 'Zainab', 'Bilal', 'Hira', 'Saad', 'Maryam', 'Ali', 'Sana', 'Daniyal', 'Iqra', 'Omar', 'Noor', 'Haris', 'Areeba',
  'Taha', 'Laiba', 'Ahmed', 'Khadija', 'Hassan', 'Amna', 'Zain', 'Mahnoor', 'Fahad', 'Rabia', 'Imran', 'Sadia', 'Asad', 'Mehwish', 'Kamran', 'Anam', 'Shahzaib', 'Iqbal', 'Sidra', 'Waqas', 'Hina', 'Junaid'];
const LAST = ['Khan', 'Ali', 'Ahmed', 'Raza', 'Malik', 'Sheikh', 'Qureshi', 'Siddiqui', 'Butt', 'Chaudhry', 'Hussain', 'Iqbal', 'Javed', 'Mirza', 'Shah', 'Memon', 'Baig', 'Farooq', 'Khattak', 'Lodhi', 'Abbasi', 'Rana', 'Hashmi', 'Gill'];
const METHODS = [['Debit/Credit Card', 'card', 6], ['Bank Card', 'bank', 2], ['Other Payment Method', 'digital_wallet', 2.5], ['Pay at Counter', 'counter', 1]];
const CHAT_Q = {
  product: ['What is in this product?', 'Does this shampoo contain sulfates?', 'Is this milk good for kids?', 'Is this product halal?', 'How much sugar is in this juice?'],
  discount: ['What products are on discount?', 'Any offers on beverages today?', 'Which snacks are on sale?'],
  alternatives: ['Show cheaper alternatives', 'Any juice under Rs. 300?', 'Cheaper cooking oil?'],
  bill: ['How much discount did I get?', 'Help me understand my bill', 'Why is my total higher than last time?'],
  recommendation: ['Suggest breakfast items under Rs. 1000', 'What should I buy for a party?', 'Recommend healthy snacks'],
  general: ['How does scan and go work?', 'Where do I show my receipt?'],
};

async function insertRows(client, table, cols, rows, chunk = 1000) {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const params = []; const values = part.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(',')})`);
    await client.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values.join(',')}`, params);
  }
}

export async function seed({ log = true } = {}) {
  const say = (...a) => log && console.log(...a);
  const data = JSON.parse(fs.readFileSync(path.resolve(here, '../../db/seed-data/products.json'), 'utf8'));
  const client = await pool.connect();
  const printed = [];
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO store_settings (id, enforce_mfa) VALUES (1, $1) ON CONFLICT DO NOTHING`, [config.prod]);
    await client.query(`INSERT INTO ai_config (id, enabled, tone, blocked_topics, quick_prompts) VALUES (1, true, 'friendly', $1, $2) ON CONFLICT DO NOTHING`,
      [['medical advice', 'politics', 'religion'], ['What products are on discount?', 'Show cheaper alternatives', "What's in this product?", 'Help me understand my bill', 'Is this product healthy?', 'Suggest breakfast snacks under Rs. 500']]);

    // ---- staff ----
    const adminPw = config.seedAdminPassword || randomPassword();
    await client.query(`INSERT INTO staff_users (name, email, role, password_hash, must_change_password) VALUES ('Super Admin', $1, 'super_admin', $2, $3)`,
      [config.seedAdminEmail.toLowerCase(), await hashPassword(adminPw), !config.seedAdminPassword]);
    printed.push(['super_admin', config.seedAdminEmail, config.seedAdminPassword ? '(the password you set in SEED_ADMIN_PASSWORD)' : adminPw]);
    if (!config.prod) {
      for (const [name, email, role] of [['Maha Tariq', 'manager@scartigo.com', 'store_manager'], ['Imran Yousuf', 'inventory@scartigo.com', 'inventory_clerk'], ['Rabia Anwar', 'support@scartigo.com', 'support_agent'], ['Saba Kazmi', 'analyst@scartigo.com', 'analyst']]) {
        const pw = randomPassword();
        await client.query(`INSERT INTO staff_users (name, email, role, password_hash) VALUES ($1,$2,$3,$4)`, [name, email, role, await hashPassword(pw)]);
        printed.push([role, email, pw]);
      }
    }

    // ---- categories & real catalogue ----
    const catIds = {};
    for (const [i, c] of data.categories.entries()) {
      const r = await client.query(`INSERT INTO categories (slug, name, color, icon, description, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [c.slug, c.name, c.color, ICONS[c.slug] || 'category', `${c.name} aisle`, i + 1]);
      catIds[c.slug] = r.rows[0].id;
    }
    const prodRows = data.products.map((p) => [p.barcode, p.name, p.brand, catIds[p.category], p.description, p.ingredients, p.allergens, p.labels, p.unit,
      p.price, p.discountPercentage, p.image, p.stock, p.lowStockThreshold, true, JSON.stringify(p.nutrition), p.nutriscore, p.novaGroup, p.source]);
    await insertRows(client, 'products', ['barcode', 'name', 'brand', 'category_id', 'description', 'ingredients', 'allergens', 'labels', 'unit', 'price',
      'discount_percentage', 'image', 'stock', 'low_stock_threshold', 'available', 'nutrition', 'nutriscore', 'nova_group', 'source'], prodRows, 500);
    await client.query(`INSERT INTO stock_movements (product_id, product_name, delta, reason, before_qty, after_qty, by_name, created_at)
        SELECT id, name, stock, 'restock', 0, stock, 'Initial stock count', now() - interval '120 days' FROM products WHERE stock > 0`);
    say(`[seed] ${prodRows.length} real products in ${data.categories.length} categories`);

    const now = Date.now();
    await client.query(`INSERT INTO offers (name, description, type, value, category, starts_at, ends_at, active) VALUES
      ('Cool Drinks Week', '15% off all beverages', 'percentage', 15, 'Beverages', $1, $2, true),
      ('Snack Attack', 'Rs. 30 off every snack', 'flat', 30, 'Snacks', $3, $4, true),
      ('Dairy Fresh Days', '8% off dairy', 'percentage', 8, 'Dairy', $5, $6, true),
      ('Monthly Grocery Saver', '6% off grocery staples', 'percentage', 6, 'Grocery', $7, $8, false)`,
    [new Date(now - 2 * DAY), new Date(now + 5 * DAY), new Date(now - 10 * DAY), new Date(now + 10 * DAY), new Date(now - 1 * DAY), new Date(now + 14 * DAY), new Date(now - 40 * DAY), new Date(now - 10 * DAY)]);
    await client.query(`INSERT INTO notifications (title, message, type, audience, sent_at, sent_by) VALUES
      ('15% OFF on your favourite beverages', 'Cool Drinks Week is live. Scan and save in-store.', 'discount', 'all', $1, 'Super Admin'),
      ('Picked for you', 'New recommendations based on your shopping activity are waiting on your home screen.', 'recommendation', 'active_30d', $2, 'Super Admin'),
      ('Snack Attack is here', 'Rs. 30 off every snack for the next 10 days.', 'offer', 'all', $3, 'Super Admin')`,
    [new Date(now - 2 * DAY), new Date(now - 6 * DAY), new Date(now - 10 * DAY)]);

    if (config.seedDemo) await seedDemo(client, say, printed);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { client.release(); }

  if (config.seedDemo) {
    const r = await refreshAll();
    say(`[seed] recommendation model trained: ${r.pairs} product pairs`);
  }
  if (log) {
    console.log('\n================ FIRST-RUN ACCOUNTS (shown once — save them now) ================');
    printed.forEach(([r, e, p]) => console.log(`  ${r.padEnd(16)} ${e.padEnd(30)} ${p}`));
    console.log('==================================================================================\n');
  }
}

async function seedDemo(client, say, printed) {
  const now = Date.now();
  const products = (await client.query(`SELECT p.id, p.name, p.brand, p.barcode, p.image, p.price, p.discount_percentage, c.slug, c.name AS cat FROM products p JOIN categories c ON c.id = p.category_id`)).rows;
  const byCat = {};
  for (const p of products) (byCat[p.slug] ||= []).push(p);
  const cats = Object.keys(byCat);
  // some products are "hits" — gives the popularity model something real to learn
  const hot = new Set(products.filter(() => rand() < 0.12).map((p) => p.id));
  const prodWeight = (p) => (hot.has(p.id) ? 6 : 1);

  // ---- shoppers ----
  const N_CUSTOMERS = 650;
  const custRows = []; const profiles = [];
  const demoPw = config.prod ? null : 'Scartigo@2026';
  for (let i = 0; i < N_CUSTOMERS; i++) {
    const name = i === 0 ? 'Muhammad Talha' : `${pick(FIRST)} ${pick(LAST)}`;
    const email = i === 0 ? 'demo@scartigo.app' : `${name.toLowerCase().replace(/[^a-z]+/g, '.')}${i}@example.com`;
    const created = new Date(now - (i === 0 ? 150 : rnd(1, 240)) * DAY - rnd(0, DAY));
    const favCats = [weighted(cats, cats.map((c) => byCat[c].length)), pick(cats), pick(cats)];
    const staples = Array.from({ length: rnd(3, 8) }, () => { const c = pick(favCats); const list = byCat[c]; return weighted(list, list.map(prodWeight)); });
    const activity = i === 0 ? 3 : weighted([0.3, 1, 2, 4], [2, 4, 3, 1]);
    profiles.push({ favCats, staples, activity, created });
    custRows.push([name, email, `+92 3${rnd(0, 4)}${rnd(0, 9)} ${rnd(1000000, 9999999)}`, i === 0 ? await hashPassword(demoPw || randomPassword()) : null,
      i % 97 === 13 ? 'blocked' : 'active', created, created]);
  }
  await insertRows(client, 'customers', ['name', 'email', 'phone', 'password_hash', 'status', 'created_at', 'last_active_at'], custRows);
  const customers = (await client.query('SELECT id, created_at FROM customers ORDER BY created_at')).rows;
  const custIdx = new Map((await client.query('SELECT id, email FROM customers')).rows.map((r) => [r.email, r.id]));
  profiles.forEach((p, i) => { p.id = custIdx.get(custRows[i][1]); });
  if (demoPw) printed.push(['app shopper', 'demo@scartigo.app', demoPw]);
  say(`[seed] ${customers.length} shoppers`);

  // ---- orders (same maths as checkout) ----
  const orderRows = []; const itemRows = []; const payRows = []; const eventRows = []; const scanRows = []; const purchased = [];
  let orderSeq = 10000;
  for (const prof of profiles) {
    const life = Math.max(1, (now - prof.created) / DAY);
    const nOrders = Math.round(prof.activity * Math.min(life, 120) / 12 * (0.6 + rand() * 0.8));
    for (let n = 0; n < nOrders; n++) {
      const t = now - Math.min(life, 120) * DAY * rand() ** 1.25;
      const lines = new Map();
      const size = rnd(1, 7);
      for (let k = 0; k < size; k++) {
        const p = rand() < 0.45 ? pick(prof.staples) : (() => { const c = rand() < 0.75 ? pick(prof.favCats) : pick(cats); return weighted(byCat[c], byCat[c].map(prodWeight)); })();
        lines.set(p.id, { p, q: Math.min(4, (lines.get(p.id)?.q || 0) + rnd(1, 2)) });
      }
      const roll = rand();
      const payStatus = roll < 0.03 ? 'failed' : roll < 0.06 ? 'refunded' : 'paid';
      const [label, method] = weighted(METHODS, METHODS.map((m) => m[2]));
      const id = crypto.randomUUID();
      let subtotal = 0, net = 0;
      for (const { p, q } of lines.values()) {
        const gross = Number(p.price) * q; const lineNet = Math.round((gross - gross * Number(p.discount_percentage) / 100) * 100) / 100;
        subtotal += gross; net += lineNet;
        itemRows.push([id, p.id, p.name, p.brand, p.cat, p.barcode, p.image, p.price, p.discount_percentage, q, lineNet]);
        if (payStatus === 'paid') { eventRows.push([prof.id, 'productPurchased', p.id, p.slug, null, new Date(t)]); purchased.push([prof.id, p.id, t]); }
        // shoppers scan products in-store before buying them
        if (rand() < 0.8) scanRows.push([prof.id, p.barcode, 'ean13', p.id, p.name, 'found', true, new Date(t - rnd(60, 1800) * 1000)]);
      }
      subtotal = Math.round(subtotal * 100) / 100; net = Math.round(net * 100) / 100;
      const card = method === 'card' ? String(rnd(1000, 9999)) : null;
      orderRows.push([id, `SC-${orderSeq++}`, prof.id, subtotal, Math.round((subtotal - net) * 100) / 100, net,
        card ? `Card (•••• ${card})` : label, payStatus, payStatus === 'paid' ? 'completed' : payStatus === 'refunded' ? 'refunded' : 'cancelled',
        'Scartigo Smart Mart — Metro Express Branch', `Self-Checkout #0${rnd(1, 6)}`, payStatus === 'refunded' ? 'Damaged item returned at the counter' : null,
        payStatus === 'refunded' ? 'Maha Tariq' : null, payStatus === 'paid' ? Math.floor(net / 100) : 0, new Date(t), new Date(t)]);
      payRows.push([id, method === 'counter' ? 'counter' : 'sandbox', method, net, payStatus === 'paid' ? 'succeeded' : payStatus === 'refunded' ? 'refunded' : 'failed',
        `TXN-SC-${crypto.randomUUID().slice(0, 10).toUpperCase()}`, card, payStatus === 'failed' ? 'Your card was declined.' : null, new Date(t)]);
    }
  }
  await insertRows(client, 'orders', ['id', 'order_no', 'customer_id', 'subtotal', 'discount', 'total', 'payment_method', 'payment_status', 'status', 'mart_location',
    'terminal_id', 'refund_reason', 'refunded_by', 'points_earned', 'created_at', 'updated_at'], orderRows, 500);
  await client.query(`SELECT setval('order_no_seq', $1)`, [orderSeq]);
  await insertRows(client, 'order_items', ['order_id', 'product_id', 'name', 'brand', 'category', 'barcode', 'image', 'unit_price', 'discount_percentage', 'quantity', 'line_total'], itemRows, 800);
  await insertRows(client, 'payments', ['order_id', 'provider', 'method', 'amount', 'status', 'transaction_id', 'card_last4', 'failure_reason', 'created_at'], payRows, 800);
  await client.query(`UPDATE customers c SET points = 100 + coalesce((SELECT sum(points_earned) FROM orders o WHERE o.customer_id = c.id), 0)`);
  await client.query(`UPDATE customers SET member_tier = CASE WHEN points >= 2000 THEN 'Platinum Mart Member' WHEN points >= 500 THEN 'Gold Mart Member' ELSE 'Silver Mart Member' END`);
  await client.query(`UPDATE customers c SET last_active_at = GREATEST(c.created_at, (SELECT max(created_at) FROM orders o WHERE o.customer_id = c.id))`);
  say(`[seed] ${orderRows.length} orders, ${itemRows.length} order lines`);

  // ---- browsing behaviour ----
  for (const prof of profiles) {
    const life = Math.min(120, Math.max(1, (now - prof.created) / DAY));
    const n = Math.round(prof.activity * life * 0.9);
    for (let k = 0; k < n; k++) {
      const t = new Date(now - life * DAY * rand());
      const c = rand() < 0.7 ? pick(prof.favCats) : pick(cats);
      const p = rand() < 0.3 ? pick(prof.staples) : weighted(byCat[c], byCat[c].map(prodWeight));
      const type = weighted(['productViewed', 'categoryViewed', 'productAddedToCart', 'wishlistAdded', 'productSearched'], [10, 3, 3, 1, 2]);
      if (type === 'categoryViewed') eventRows.push([prof.id, type, null, c, null, t]);
      else if (type === 'productSearched') eventRows.push([prof.id, type, null, null, p.brand.toLowerCase().slice(0, 40), t]);
      else eventRows.push([prof.id, type, p.id, p.slug, null, t]);
      if (type === 'productViewed' && rand() < 0.35) scanRows.push([prof.id, p.barcode, 'ean13', p.id, p.name, 'found', false, t]);
    }
  }
  // scans of barcodes the store doesn't stock (these show up in "Barcodes not in inventory")
  const unknown = ['8964000731406', '8961014006024', '8964000214303', '8964002350013', '6291003001215', '8901058000290', '8964000102121', '5449000000996'];
  for (let k = 0; k < 1400; k++) scanRows.push([pick(profiles).id, weighted(unknown, [9, 6, 5, 4, 3, 2, 2, 1]), 'ean13', null, 'Unknown product', 'not_found', false, new Date(now - 60 * DAY * rand() ** 1.3)]);
  await insertRows(client, 'interaction_events', ['customer_id', 'type', 'product_id', 'category_slug', 'search_query', 'created_at'], eventRows, 1500);
  await insertRows(client, 'scans', ['customer_id', 'barcode', 'barcode_type', 'product_id', 'product_name', 'result', 'added_to_cart', 'created_at'], scanRows, 1200);
  say(`[seed] ${eventRows.length} behaviour events, ${scanRows.length} scans`);

  // ---- wishlists & reviews ----
  const wish = new Set(); const wishRows = [];
  for (const e of eventRows) if (e[1] === 'wishlistAdded' && !wish.has(e[0] + e[2])) { wish.add(e[0] + e[2]); wishRows.push([e[0], e[2], e[5]]); }
  await insertRows(client, 'wishlist_items', ['customer_id', 'product_id', 'created_at'], wishRows, 1500);
  const COMMENTS = ['Great quality, will buy again.', 'Good value for money.', 'Fresh and tasty.', 'Exactly as described.', 'Kids love it!', 'A bit pricey but worth it.', 'Packaging could be better.', ''];
  const reviewed = new Set(); const revRows = [];
  for (const [cid, pid, t] of purchased) {
    if (rand() > 0.28 || reviewed.has(cid + pid)) continue;
    reviewed.add(cid + pid);
    const r = hot.has(pid) ? weighted([5, 4, 3], [6, 3, 1]) : weighted([5, 4, 3, 2, 1], [4, 4, 2, 1, 0.5]);
    revRows.push([pid, cid, r, r >= 4 ? pick(COMMENTS.slice(0, 5).concat('')) : pick(COMMENTS.slice(5)), new Date(t + rnd(1, 5) * DAY)]);
  }
  await client.query('ALTER TABLE product_reviews DISABLE TRIGGER trg_reviews_rating');
  await insertRows(client, 'product_reviews', ['product_id', 'customer_id', 'rating', 'comment', 'created_at'], revRows, 1500);
  await client.query('ALTER TABLE product_reviews ENABLE TRIGGER trg_reviews_rating');
  await client.query(`UPDATE products p SET rating = r.avg, rating_count = r.n FROM (SELECT product_id, round(avg(rating)::numeric, 2) avg, count(*) n FROM product_reviews GROUP BY 1) r WHERE r.product_id = p.id`);
  say(`[seed] ${wishRows.length} wishlist items, ${revRows.length} reviews`);

  // ---- Scart AI conversations ----
  const chatRows = []; const msgRows = [];
  for (let k = 0; k < 420; k++) {
    const id = crypto.randomUUID(); const topic = weighted(Object.keys(CHAT_Q), [5, 4, 3, 3, 3, 1]);
    const t = now - 45 * DAY * rand(); const p = pick(products);
    chatRows.push([id, pick(profiles).id, topic, rand() > 0.25 ? rand() > 0.12 : null, rand() < 0.05, rnd(700, 2600), 'gemini-2.5-flash', new Date(t), new Date(t)]);
    const q = pick(CHAT_Q[topic]);
    const a = topic === 'discount' ? `Today's top deal: ${p.name} at ${p.discount_percentage}% off. Scan it in the aisle to add it to your cart.`
      : topic === 'alternatives' ? `Here are cheaper options in ${p.cat}: • ${p.name} (${p.brand}) — Rs. ${Math.round(p.price)}`
        : topic === 'bill' ? 'Your discount is shown on the receipt under "Discount". It comes from product offers active when you paid.'
          : `${p.name} by ${p.brand} is available for Rs. ${Math.round(p.price)}. Check the pack for full ingredients.`;
    msgRows.push([id, 'user', q, new Date(t)], [id, 'assistant', a, new Date(t + 1500)]);
  }
  await insertRows(client, 'ai_chats', ['id', 'customer_id', 'topic', 'helpful', 'flagged', 'avg_response_ms', 'model', 'created_at', 'updated_at'], chatRows);
  await insertRows(client, 'ai_messages', ['chat_id', 'role', 'text', 'created_at'], msgRows);
  say(`[seed] ${chatRows.length} AI conversations`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reset = process.argv.includes('--reset');
  (async () => {
    if (reset) {
      if (config.prod && !process.argv.includes('--force')) throw new Error('Refusing to reset a production database (add --force if you really mean it).');
      await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      console.log('[db] schema dropped');
    }
    await migrate();
    if (await one('SELECT 1 FROM staff_users LIMIT 1')) console.log('[seed] database already has data — skipped (use npm run db:reset to start over)');
    else await seed();
    await pool.end();
  })().catch((e) => { console.error(e); process.exit(1); });
}
