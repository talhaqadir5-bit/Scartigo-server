// Barcode scanning: match a real scanned code against the store's inventory.
// Unknown codes are looked up on Open Food Facts (world-wide open product database) so the shopper is told
// what they scanned ("not stocked here") and staff see the real product name in Scan analytics.
import { config } from '../config.js';
import { one, query } from '../db/pool.js';
import { parseScan } from '../lib/barcode.js';
import { liveOffers } from '../lib/pricing.js';
import { PRODUCT_COLS, PRODUCT_FROM, appProduct } from '../lib/products.js';

const cache = new Map(); // barcode -> { at, data }
async function openFoodFacts(code) {
  if (!config.offLookup || !/^\d{8,14}$/.test(code)) return null;
  const hit = cache.get(code);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.data;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3500);
  let data = null;
  try {
    const r = await fetch(`${config.offBaseUrl}/api/v2/product/${code}.json?fields=code,product_name,brands,image_front_url,quantity,categories`, {
      headers: { 'User-Agent': config.offUserAgent }, signal: ctrl.signal });
    if (r.ok) {
      const j = await r.json();
      if (j.status === 1 && j.product?.product_name) {
        const img = j.product.image_front_url;
        data = { barcode: code, name: String(j.product.product_name).slice(0, 100), brand: String(j.product.brands || '').split(',')[0].slice(0, 60),
          image: typeof img === 'string' && img.startsWith('https://') ? img : '', unit: j.product.quantity || undefined };
      }
    }
  } catch { /* offline or slow: the scan still completes as "not found" */ } finally { clearTimeout(t); }
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  cache.set(code, { at: Date.now(), data });
  return data;
}

export async function lookupScan({ raw, type, customerId }) {
  const parsed = parseScan(raw);
  let row = null;
  if (parsed.productId) row = await one(`SELECT ${PRODUCT_COLS} FROM ${PRODUCT_FROM} WHERE p.id = $1`, [parsed.productId]);
  else if (parsed.codes.length) row = await one(`SELECT ${PRODUCT_COLS} FROM ${PRODUCT_FROM} WHERE p.barcode = ANY($1) ORDER BY array_position($1, p.barcode) LIMIT 1`, [parsed.codes]);
  if (row && (!row.available || !row.category_active)) row = null; // hidden by staff

  let external = null;
  if (!row && !parsed.invalid) external = await openFoodFacts(parsed.codes.find((c) => c.length === 13) || parsed.codes[0]);

  const scan = await one(
    `INSERT INTO scans (customer_id, barcode, barcode_type, product_id, product_name, result) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [customerId || null, row?.barcode || parsed.display || String(raw).slice(0, 32), type ? String(type).slice(0, 20) : null, row?.id || null,
      row ? row.name : external ? `Not stocked: ${external.brand ? external.brand + ' ' : ''}${external.name}`.slice(0, 120) : 'Unknown product',
      row ? 'found' : 'not_found']);
  if (row && customerId)
    await query(`INSERT INTO interaction_events (customer_id, type, product_id, category_slug) VALUES ($1,'productScanned',$2,$3)`, [customerId, row.id, row.category_slug]);

  return {
    scanId: scan.id,
    found: !!row,
    product: row ? appProduct(row, await liveOffers()) : null,
    external,
    barcode: parsed.display,
    checksumValid: parsed.checksumOk ?? null,
  };
}

// Mark the most recent scan of a product as converted when the shopper adds it to the cart.
export async function markScanAddedToCart(customerId, productId) {
  await query(`UPDATE scans SET added_to_cart = true WHERE id = (
      SELECT id FROM scans WHERE customer_id = $1 AND product_id = $2 AND created_at >= now() - interval '30 minutes' ORDER BY created_at DESC LIMIT 1)`,
  [customerId, productId]);
}
