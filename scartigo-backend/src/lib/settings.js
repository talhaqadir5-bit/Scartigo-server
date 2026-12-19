import { one } from '../db/pool.js';

let cache = { at: 0, row: null };
export const invalidateSettings = () => { cache.at = 0; };
export async function getSettings() {
  if (Date.now() - cache.at < 10000 && cache.row) return cache.row;
  const row = await one('SELECT * FROM store_settings WHERE id = 1');
  cache = { at: Date.now(), row: row || {} };
  return cache.row;
}
// shape used by the admin dashboard
export const publicSettings = (s) => ({
  id: String(s.id), storeName: s.store_name, currency: s.currency, taxRate: Number(s.tax_rate), lowStockDefault: s.low_stock_default,
  sessionTimeoutMin: s.session_timeout_min, enforceMfa: s.enforce_mfa, maintenanceMode: s.maintenance_mode,
  martLocation: s.mart_location, createdAt: s.created_at, updatedAt: s.updated_at,
});
