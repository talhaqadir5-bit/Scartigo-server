// Staff authentication for the admin dashboard. Same contract as scartigo-admin/server/src/routes/auth.js,
// backed by PostgreSQL instead of the JSON file.
import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { config } from '../../config.js';
import { one, query } from '../../db/pool.js';
import { requireAuth, csrfGuard } from '../../middleware/staffAuth.js';
import { HttpError, validate } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { getSettings } from '../../lib/settings.js';
import {
  hashPassword, verifyPassword, DUMMY_HASH, signAccess, signMfa, verifyMfa,
  newRefreshToken, sha256, encrypt, decrypt, publicUser,
} from '../../lib/security.js';
import { permissionsFor } from '../../rbac/permissions.js';

const router = Router();
authenticator.options = { window: 1 };
const COOKIE = 'scg_rt';
const csrf = csrfGuard(config.adminOrigins);
const GENERIC = 'Invalid email or password, or the account is temporarily locked.';

const limiter = (limit) => rateLimit({
  windowMs: 15 * 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
  skip: () => config.test,
  message: { error: 'Too many attempts. Please wait 15 minutes and try again.' },
});

export const passwordPolicy = z.string().min(12, 'Use at least 12 characters').max(128)
  .regex(/[a-z]/, 'Add a lowercase letter').regex(/[A-Z]/, 'Add an uppercase letter')
  .regex(/\d/, 'Add a number').regex(/[^A-Za-z0-9]/, 'Add a symbol');
const email = z.string().trim().toLowerCase().email().max(120);
const code6 = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

function setCookie(res, token) {
  res.cookie(COOKIE, token, { httpOnly: true, secure: config.prod, sameSite: 'strict', path: '/api/auth', maxAge: config.refreshTtlMs });
}

async function startSession(req, res, user) {
  const token = newRefreshToken();
  const s = await one(
    `INSERT INTO staff_sessions (user_id, token_hash, expires_at, ip, ua) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [user.id, sha256(token), new Date(Date.now() + config.refreshTtlMs), req.ip, (req.get('user-agent') || '').slice(0, 160)]);
  setCookie(res, token);
  await query('UPDATE staff_users SET last_login_at = now(), failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);
  return { accessToken: signAccess(user, s.id), sid: s.id };
}

async function session(user, extra = {}) {
  const st = await getSettings();
  return {
    ...extra, user: publicUser(user), permissions: permissionsFor(user.role),
    sessionTimeoutMin: st.session_timeout_min || 15,
    mfaSetupRequired: !!st.enforce_mfa && ['super_admin', 'admin'].includes(user.role) && !user.mfa_enabled,
  };
}

async function recordFailure(user) {
  if (!user) return;
  await query(
    `UPDATE staff_users SET failed_logins = failed_logins + 1,
       locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + ($3 || ' milliseconds')::interval ELSE locked_until END
     WHERE id = $1`, [user.id, config.maxFailedLogins, String(config.lockoutMs)]);
}
const isLocked = (u) => !!(u?.locked_until && new Date(u.locked_until) > new Date());
const userBy = (col, v) => one(`SELECT * FROM staff_users WHERE ${col} = $1`, [v]);

// ---- login (step 1) ----
router.post('/login', limiter(15), async (req, res) => {
  const { email: em, password } = validate(z.object({ email, password: z.string().min(1).max(128) }).strict(), req.body);
  const user = await userBy('email', em);
  const locked = isLocked(user);
  const ok = await verifyPassword(password, user?.password_hash || DUMMY_HASH);
  if (!user || locked || !ok || user.status !== 'active') {
    if (user && !locked) await recordFailure(user);
    await audit(req, 'auth.login_failed', em, { actorName: em });
    throw new HttpError(401, GENERIC);
  }
  if (user.mfa_enabled) return res.json({ mfaRequired: true, mfaToken: signMfa(user) });
  const { accessToken } = await startSession(req, res, user);
  req.user = user;
  await audit(req, 'auth.login', user.email);
  res.json(await session(user, { accessToken }));
});

// ---- login (step 2: TOTP) ----
router.post('/mfa', limiter(10), async (req, res) => {
  const { mfaToken, code } = validate(z.object({ mfaToken: z.string().max(2000), code: code6 }).strict(), req.body);
  let p; try { p = verifyMfa(mfaToken); } catch { throw new HttpError(401, 'Your verification expired. Please sign in again.'); }
  const user = await userBy('id', p.sub);
  if (!user || user.status !== 'active' || isLocked(user) || !user.mfa_secret) throw new HttpError(401, GENERIC);
  const delta = authenticator.checkDelta(code, decrypt(user.mfa_secret));
  const step = Math.floor(Date.now() / 30000) + (delta ?? 0);
  if (delta === null || step <= Number(user.last_totp_step || 0)) { // invalid or replayed code
    await recordFailure(user);
    await audit(req, 'auth.mfa_failed', user.email, { actorName: user.name });
    throw new HttpError(401, 'That code is not valid. Check your authenticator app and try again.');
  }
  await query('UPDATE staff_users SET last_totp_step = $2 WHERE id = $1', [user.id, step]);
  const { accessToken } = await startSession(req, res, user);
  req.user = user;
  await audit(req, 'auth.login', user.email, { mfa: true });
  res.json(await session(user, { accessToken }));
});

// ---- silent refresh with rotation + reuse detection ----
router.post('/refresh', csrf, limiter(120), async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (!token || typeof token !== 'string') throw new HttpError(401, 'Please sign in.');
  const h = sha256(token);
  const s = await one('SELECT * FROM staff_sessions WHERE token_hash = $1', [h]);
  if (!s) {
    const reused = await one('SELECT * FROM staff_sessions WHERE prev_hash = $1', [h]);
    if (reused) {
      if (Date.now() - new Date(reused.rotated_at) < 10000) { // two tabs racing: hand out an access token only
        const u = await userBy('id', reused.user_id);
        if (u?.status === 'active' && !reused.revoked) return res.json(await session(u, { accessToken: signAccess(u, reused.id) }));
      } else {
        await query('UPDATE staff_sessions SET revoked = true WHERE id = $1', [reused.id]); // stolen-token replay: kill the session
        await audit(req, 'auth.refresh_reuse_detected', reused.user_id, { actorName: 'system' });
      }
    }
    res.clearCookie(COOKIE, { path: '/api/auth' });
    throw new HttpError(401, 'Please sign in.');
  }
  const user = await userBy('id', s.user_id);
  if (s.revoked || new Date(s.expires_at) < new Date() || !user || user.status !== 'active') {
    res.clearCookie(COOKIE, { path: '/api/auth' });
    throw new HttpError(401, 'Please sign in.');
  }
  const next = newRefreshToken();
  const upd = await query(
    `UPDATE staff_sessions SET prev_hash = $2, token_hash = $3, rotated_at = now(), last_used_at = now()
      WHERE id = $1 AND token_hash = $2`, [s.id, h, sha256(next)]);
  if (!upd.rowCount) throw new HttpError(401, 'Please sign in.'); // lost a concurrent rotation race
  setCookie(res, next);
  res.json(await session(user, { accessToken: signAccess(user, s.id) }));
});

router.post('/logout', csrf, async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (typeof token === 'string') await query('UPDATE staff_sessions SET revoked = true WHERE token_hash = $1', [sha256(token)]);
  res.clearCookie(COOKIE, { path: '/api/auth' });
  res.json({ ok: true });
});

// ---- authenticated account endpoints ----
router.get('/me', requireAuth, async (req, res) => res.json(await session(req.user)));

router.post('/change-password', requireAuth, limiter(10), async (req, res) => {
  const { currentPassword, newPassword } = validate(z.object({ currentPassword: z.string().max(128), newPassword: passwordPolicy }).strict(), req.body);
  if (!(await verifyPassword(currentPassword, req.user.password_hash))) throw new HttpError(400, 'Your current password is incorrect.');
  if (await verifyPassword(newPassword, req.user.password_hash)) throw new HttpError(400, 'Choose a password you have not used before.');
  if (newPassword.toLowerCase().includes(req.user.email.split('@')[0].toLowerCase())) throw new HttpError(400, 'Your password should not contain your email name.');
  await query('UPDATE staff_users SET password_hash = $2, must_change_password = false, password_changed_at = now() WHERE id = $1',
    [req.user.id, await hashPassword(newPassword)]);
  await query('UPDATE staff_sessions SET revoked = true WHERE user_id = $1 AND id <> $2', [req.user.id, req.sid]); // sign out other devices
  await audit(req, 'auth.password_changed', req.user.email);
  res.json({ ok: true });
});

router.get('/sessions', requireAuth, async (req, res) => {
  const rows = (await query(
    `SELECT id, ip, ua, created_at, last_used_at FROM staff_sessions
      WHERE user_id = $1 AND NOT revoked AND expires_at > now() ORDER BY last_used_at DESC`, [req.user.id])).rows;
  res.json(rows.map((s) => ({ id: s.id, ip: s.ip, ua: s.ua, createdAt: s.created_at, lastUsedAt: s.last_used_at, current: s.id === req.sid })));
});
router.delete('/sessions/:id', requireAuth, async (req, res) => {
  const r = await query('UPDATE staff_sessions SET revoked = true WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
  if (!r.rowCount) throw new HttpError(404, 'Session not found.');
  await audit(req, 'auth.session_revoked', req.user.email);
  res.json({ ok: true });
});
router.post('/logout-all', requireAuth, async (req, res) => {
  await query('UPDATE staff_sessions SET revoked = true WHERE user_id = $1', [req.user.id]);
  res.clearCookie(COOKIE, { path: '/api/auth' });
  await audit(req, 'auth.logout_all', req.user.email);
  res.json({ ok: true });
});

// ---- two-factor authentication ----
router.post('/mfa/setup', requireAuth, limiter(20), async (req, res) => {
  if (req.user.mfa_enabled) throw new HttpError(400, 'Two-factor authentication is already on.');
  const secret = authenticator.generateSecret(20);
  await query('UPDATE staff_users SET pending_mfa_secret = $2 WHERE id = $1', [req.user.id, encrypt(secret)]);
  const otpauth = authenticator.keyuri(req.user.email, 'Scartigo Admin', secret);
  res.json({ qr: await QRCode.toDataURL(otpauth, { margin: 1, width: 220 }), secret });
});
router.post('/mfa/enable', requireAuth, limiter(10), async (req, res) => {
  const { code } = validate(z.object({ code: code6 }).strict(), req.body);
  if (!req.user.pending_mfa_secret) throw new HttpError(400, 'Start setup first.');
  if (!authenticator.check(code, decrypt(req.user.pending_mfa_secret))) throw new HttpError(400, 'That code is not valid. Try again.');
  await query(`UPDATE staff_users SET mfa_secret = pending_mfa_secret, pending_mfa_secret = NULL, mfa_enabled = true, last_totp_step = $2 WHERE id = $1`,
    [req.user.id, Math.floor(Date.now() / 30000)]);
  await audit(req, 'auth.mfa_enabled', req.user.email);
  res.json({ ok: true });
});
router.post('/mfa/disable', requireAuth, limiter(10), async (req, res) => {
  const { password, code } = validate(z.object({ password: z.string().max(128), code: code6 }).strict(), req.body);
  const st = await getSettings();
  if (st.enforce_mfa && ['super_admin', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Your organisation requires two-factor authentication for your role.');
  if (!req.user.mfa_secret || !(await verifyPassword(password, req.user.password_hash)) || !authenticator.check(code, decrypt(req.user.mfa_secret)))
    throw new HttpError(400, 'Password or code is incorrect.');
  await query('UPDATE staff_users SET mfa_enabled = false, mfa_secret = NULL WHERE id = $1', [req.user.id]);
  await audit(req, 'auth.mfa_disabled', req.user.email);
  res.json({ ok: true });
});

export default router;
