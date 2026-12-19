// Single source of truth for prices. The app shows product.discountPercentage and computes
// line = price * qty - price * pct/100 * qty; checkout uses exactly the same maths server-side,
// so what the shopper sees is what they are charged. Live admin offers are folded into the percentage.
import { many } from '../db/pool.js';

let cache = { at: 0, offers: [] };
export const invalidateOffers = () => { cache.at = 0; };

export async function liveOffers() {
  if (Date.now() - cache.at < 30000) return cache.offers;
  const offers = await many(
    `SELECT id, name, type, value, lower(category) AS category FROM offers
      WHERE active AND starts_at <= now() AND ends_at >= now()`);
  cache = { at: Date.now(), offers };
  return offers;
}

export const round2 = (n) => Math.round(n * 100) / 100;

// product: { price, discount_percentage, category_name }
export function effectiveDiscount(product, offers) {
  let best = Number(product.discount_percentage) || 0;
  const price = Number(product.price) || 0;
  const cat = (product.category_name || '').toLowerCase();
  for (const o of offers) {
    if (o.category && o.category !== cat) continue;
    const pct = o.type === 'percentage' ? Number(o.value) : price > 0 ? (Number(o.value) / price) * 100 : 0;
    if (pct > best) best = pct;
  }
  return round2(Math.min(90, best));
}

export function lineFor(price, pct, qty) {
  const gross = price * qty;
  const disc = ((price * pct) / 100) * qty;
  return { gross: round2(gross), discount: round2(disc), net: round2(gross - disc) };
}
