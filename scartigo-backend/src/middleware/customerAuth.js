// Mobile app (shopper) authentication. Access tokens are short-lived JWTs with their own secret,
// issuer and audience; each request re-checks the session and the account status in the database,
// so blocking a shopper in the admin dashboard takes effect immediately.
import { verifyAppAccess } from '../lib/security.js';
import { one, query } from '../db/pool.js';
import { HttpError } from '../lib/http.js';

async function load(req) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  let p;
  try { p = verifyAppAccess(token); } catch { throw new HttpError(401, 'Your session has expired. Please sign in again.', undefined, 'TOKEN_EXPIRED'); }
  const row = await one(
    `SELECT c.* FROM customers c JOIN customer_sessions s ON s.customer_id = c.id
      WHERE c.id = $1 AND s.id = $2 AND NOT s.revoked AND s.expires_at > now()`, [p.sub, p.sid]);
  if (!row) throw new HttpError(401, 'Your session is no longer valid. Please sign in again.', undefined, 'SESSION_INVALID');
  if (row.status === 'blocked') throw new HttpError(403, 'This account has been suspended. Please contact Scartigo support.', undefined, 'ACCOUNT_BLOCKED');
  if (row.status !== 'active') throw new HttpError(401, 'This account is not active.', undefined, 'SESSION_INVALID');
  // cheap activity marker for "active in last 30 days" audiences (at most once a minute)
  if (!row.last_active_at || Date.now() - new Date(row.last_active_at) > 60000)
    query('UPDATE customers SET last_active_at = now() WHERE id = $1', [row.id]).catch(() => {});
  req.customer = row;
  req.csid = p.sid;
  return row;
}

export async function requireCustomer(req, _res, next) {
  try {
    if (!(await load(req))) throw new HttpError(401, 'Please sign in to continue.', undefined, 'AUTH_REQUIRED');
    next();
  } catch (e) { next(e); }
}
// Browsing the catalogue works signed-out; when a token is present it personalises the response.
export async function optionalCustomer(req, _res, next) {
  try { await load(req); next(); } catch (e) { next(e); }
}
