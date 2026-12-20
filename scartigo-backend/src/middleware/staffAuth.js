// Admin dashboard authentication & authorization (same behaviour as the original admin API).
import { verifyAccess } from '../lib/security.js';
import { one } from '../db/pool.js';
import { HttpError } from '../lib/http.js';
import { hasPermission } from '../rbac/permissions.js';
import { getSettings } from '../lib/settings.js';

export async function requireAuth(req, _res, next) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Please sign in to continue.'));
  let payload;
  try { payload = verifyAccess(token); } catch { return next(new HttpError(401, 'Your session has expired. Please sign in again.')); }
  try {
    const row = await one(
      `SELECT u.*, s.id AS session_id FROM staff_users u
         JOIN staff_sessions s ON s.user_id = u.id
        WHERE u.id = $1 AND s.id = $2 AND NOT s.revoked AND s.expires_at > now()`, [payload.sub, payload.sid]);
    if (!row) return next(new HttpError(401, 'Your session is no longer valid.'));
    if (row.status !== 'active') return next(new HttpError(401, 'This account is not active.'));
    req.user = row;            // role is read from the DB (not the token) so role changes apply immediately
    req.sid = payload.sid;
    next();
  } catch (e) { next(e); }
}

// deny by default; every protected route names its permission
export const requirePerm = (...perms) => async (req, _res, next) => {
  try {
    if (!req.user) throw new HttpError(401, 'Please sign in to continue.');
    if (req.user.must_change_password) throw new HttpError(403, 'You must change your password before continuing.');
    const st = await getSettings();
    if (st?.enforce_mfa && ['super_admin', 'admin'].includes(req.user.role) && !req.user.mfa_enabled)
      throw new HttpError(403, 'Set up two-factor authentication to continue.');
    if (!perms.some((p) => hasPermission(req.user.role, p))) throw new HttpError(403, 'You do not have permission to do that.');
    next();
  } catch (e) { next(e); }
};

// CSRF defence for the cookie-authenticated endpoints (refresh / logout)
export function csrfGuard(allowedOrigins) {
  const allowed = [].concat(allowedOrigins);
  return (req, _res, next) => {
    if (req.get('x-requested-with') !== 'scartigo-admin') return next(new HttpError(403, 'Blocked request.'));
    const origin = req.get('origin');
    if (origin && !allowed.includes(origin)) return next(new HttpError(403, 'Blocked request.'));
    next();
  };
}
