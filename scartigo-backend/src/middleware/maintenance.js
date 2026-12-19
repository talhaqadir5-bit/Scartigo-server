import { getSettings } from '../lib/settings.js';

// When staff switch on "maintenance mode" in the admin dashboard, the shopper API pauses (except config/health).
export async function maintenanceGate(req, res, next) {
  try {
    if (req.path === '/config' || req.path === '/health') return next();
    const st = await getSettings();
    if (st.maintenance_mode) return res.status(503).set('Retry-After', '300').json({ error: 'Scartigo is undergoing maintenance. Please try again in a few minutes.', code: 'MAINTENANCE' });
    next();
  } catch (e) { next(e); }
}
