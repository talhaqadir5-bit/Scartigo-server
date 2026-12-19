// Shopper accounts for the mobile app: register, login, token refresh (rotation + reuse detection),
// profile, password change/reset, sign-out, account deletion.
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { config } from '../../config.js';
import { one, query, tx } from '../../db/pool.js';
import { requireCustomer } from '../../middleware/customerAuth.js';
import { HttpError, validate } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { hashPassword, verifyPassword, DUMMY_HASH, signAppAccess, newRefreshToken, sha256, timingSafeEqualHex } from '../../lib/security.js';
import { sendPasswordResetCode } from '../../services/mailer.js';

const router = Router();
const limiter = (limit, windowMin = 15) => rateLimit({
  windowMs: windowMin * 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false, skip: () => config.test,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

const COMMON = new Set(['password', 'password1', '12345678', '123456789', 'qwerty123', 'iloveyou1', 'pakistan1', 'scartigo1', 'abc12345', 'password123', '11111111']);
const password = z.string().min(8, 'Use at least 8 characters').max(128)
  .regex(/[A-Za-z]/, 'Add at least one letter').regex(/\d/, 'Add at least one number')
  .refine((p) => !COMMON.has(p.toLowerCase()), 'This password is too common. Choose another one.');
const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(120);
const name = z.string().trim().min(2, 'Enter your full name').max(80).regex(/^[\p{L}\p{M} .'-]+$/u, 'Use letters only');
const phone = z.string().trim().max(20).regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number');
const GENERIC = 'Invalid email or password.';

export const publicCustomer = (c) => ({
  id: c.id, name: c.name, email: c.email, phone: c.phone || undefined, avatar: c.avatar || undefined,
  memberTier: c.member_tier, points: c.points, createdAt: c.created_at,
});

async function issueTokens(req, customer) {
  const refreshToken = newRefreshToken();
  const s = await one(`INSERT INTO customer_sessions (customer_id, token_hash, expires_at, device, ip) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [customer.id, sha256(refreshToken), new Date(Date.now() + config.appRefreshTtlMs), (req.get('user-agent') || '').slice(0, 160), req.ip]);
  return { accessToken: signAppAccess(customer, s.id), refreshToken, expiresIn: 900 };
}

router.post('/register', limiter(10, 60), async (req, res) => {
  const d = validate(z.object({ name, email, password, phone: phone.optional().or(z.literal('')) }).strict(), req.body);
  if (d.password.toLowerCase().includes(d.email.split('@')[0])) throw new HttpError(422, 'Please check the highlighted fields.', [{ path: 'password', message: 'Your password should not contain your email name' }]);
  const exists = await one('SELECT 1 FROM customers WHERE email = $1', [d.email]);
  if (exists) throw new HttpError(409, 'An account with this email already exists. Please sign in instead.', undefined, 'EMAIL_TAKEN');
  const c = await one(`INSERT INTO customers (name, email, phone, password_hash, member_tier, points) VALUES ($1,$2,$3,$4,'Silver Mart Member',100) RETURNING *`,
    [d.name, d.email, d.phone || null, await hashPassword(d.password)]);
  await query(`INSERT INTO notifications (title, message, type, audience, customer_id) VALUES ($1,$2,'system','customer',$3)`,
    ['Smart Mart Welcome Gift', 'Welcome to Scartigo! You have 100 mart points. Scan any product in-store to start shopping.', c.id]);
  req.customer = c;
  await audit(req, 'customer.register', c.email);
  res.status(201).json({ user: publicCustomer(c), ...(await issueTokens(req, c)) });
});

router.post('/login', limiter(20), async (req, res) => {
  const d = validate(z.object({ email, password: z.string().min(1).max(128) }).strict(), req.body);
  const c = await one('SELECT * FROM customers WHERE email = $1', [d.email]);
  const locked = !!(c?.locked_until && new Date(c.locked_until) > new Date());
  const ok = await verifyPassword(d.password, c?.password_hash || DUMMY_HASH);
  if (!c || !ok || locked || c.status === 'deleted') {
    if (c && !locked) await query(`UPDATE customers SET failed_logins = failed_logins + 1,
        locked_until = CASE WHEN failed_logins + 1 >= 8 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id = $1`, [c.id]);
    throw new HttpError(401, locked ? 'Too many failed attempts. Please try again in 15 minutes.' : GENERIC, undefined, 'INVALID_CREDENTIALS');
  }
  if (c.status === 'blocked') throw new HttpError(403, 'This account has been suspended. Please contact Scartigo support.', undefined, 'ACCOUNT_BLOCKED');
  await query('UPDATE customers SET failed_logins = 0, locked_until = NULL, last_login_at = now(), last_active_at = now() WHERE id = $1', [c.id]);
  res.json({ user: publicCustomer(c), ...(await issueTokens(req, c)) });
});

// Refresh-token rotation: every refresh returns a new refresh token; presenting an old one revokes the session.
router.post('/refresh', limiter(120), async (req, res) => {
  const { refreshToken } = validate(z.object({ refreshToken: z.string().min(20).max(200) }).strict(), req.body);
  const h = sha256(refreshToken);
  const s = await one('SELECT * FROM customer_sessions WHERE token_hash = $1', [h]);
  if (!s) {
    const reused = await one('SELECT * FROM customer_sessions WHERE prev_hash = $1', [h]);
    if (reused && Date.now() - new Date(reused.rotated_at) > 15000) {
      await query('UPDATE customer_sessions SET revoked = true WHERE id = $1', [reused.id]);
      await audit(req, 'customer.refresh_reuse_detected', reused.customer_id, { actorType: 'system', actorName: 'system' });
    }
    throw new HttpError(401, 'Please sign in again.', undefined, 'SESSION_INVALID');
  }
  const c = await one('SELECT * FROM customers WHERE id = $1', [s.customer_id]);
  if (s.revoked || new Date(s.expires_at) < new Date() || !c || c.status !== 'active')
    throw new HttpError(401, c?.status === 'blocked' ? 'This account has been suspended.' : 'Please sign in again.', undefined, c?.status === 'blocked' ? 'ACCOUNT_BLOCKED' : 'SESSION_INVALID');
  const next = newRefreshToken();
  const upd = await query(`UPDATE customer_sessions SET prev_hash = $2, token_hash = $3, rotated_at = now(), last_used_at = now(), expires_at = $4
      WHERE id = $1 AND token_hash = $2`, [s.id, h, sha256(next), new Date(Date.now() + config.appRefreshTtlMs)]);
  if (!upd.rowCount) throw new HttpError(401, 'Please sign in again.', undefined, 'SESSION_INVALID');
  res.json({ user: publicCustomer(c), accessToken: signAppAccess(c, s.id), refreshToken: next, expiresIn: 900 });
});

router.post('/logout', async (req, res) => {
  const t = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
  if (t) await query('UPDATE customer_sessions SET revoked = true WHERE token_hash = $1', [sha256(t)]);
  res.json({ ok: true });
});

// ---- password reset (6-digit code, 15 min, 5 attempts, delivered by email) ----
router.post('/forgot-password', limiter(5, 60), async (req, res) => {
  const d = validate(z.object({ email }).strict(), req.body);
  const c = await one(`SELECT * FROM customers WHERE email = $1 AND status = 'active'`, [d.email]);
  if (c) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await query(`INSERT INTO password_resets (customer_id, code_hash, expires_at) VALUES ($1,$2, now() + interval '15 minutes')`, [c.id, sha256(`${c.id}:${code}`)]);
    await sendPasswordResetCode(c, code);
  }
  res.json({ ok: true, message: 'If an account exists for this email, we sent a 6-digit reset code.' }); // no account enumeration
});
router.post('/reset-password', limiter(10, 60), async (req, res) => {
  const d = validate(z.object({ email, code: z.string().regex(/^\d{6}$/), newPassword: password }).strict(), req.body);
  const bad = () => new HttpError(400, 'That code is invalid or has expired. Request a new one.', undefined, 'RESET_INVALID');
  await tx(async (t) => {
    const c = await t.one(`SELECT * FROM customers WHERE email = $1 AND status = 'active'`, [d.email]);
    if (!c) throw bad();
    const r = await t.one(`SELECT * FROM password_resets WHERE customer_id = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [c.id]);
    if (!r || r.attempts >= 5) throw bad();
    if (!timingSafeEqualHex(r.code_hash, sha256(`${c.id}:${d.code}`))) {
      await t.query('UPDATE password_resets SET attempts = attempts + 1 WHERE id = $1', [r.id]);
      throw bad();
    }
    await t.query('UPDATE password_resets SET used_at = now() WHERE id = $1', [r.id]);
    await t.query('UPDATE customers SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [c.id, await hashPassword(d.newPassword)]);
    await t.query('UPDATE customer_sessions SET revoked = true WHERE customer_id = $1', [c.id]);
  });
  res.json({ ok: true });
});

// ---- profile ----
router.get('/me', requireCustomer, (req, res) => res.json(publicCustomer(req.customer)));

router.patch('/me', requireCustomer, async (req, res) => {
  const d = validate(z.object({
    name: name.optional(), phone: phone.optional().or(z.literal('')),
    avatar: z.string().max(500).refine((v) => v === '' || /^https:\/\//.test(v), 'Use an https:// image link').optional(),
    email: email.optional(), marketingOptIn: z.boolean().optional(),
  }).strict(), req.body);
  if (d.email && d.email !== req.customer.email && await one('SELECT 1 FROM customers WHERE email = $1', [d.email]))
    throw new HttpError(409, 'This email is already used by another account.', [{ path: 'email', message: 'Already in use' }]);
  const c = await one(`UPDATE customers SET name = COALESCE($2, name), phone = CASE WHEN $3::text IS NULL THEN phone ELSE nullif($3, '') END,
      avatar = CASE WHEN $4::text IS NULL THEN avatar ELSE nullif($4, '') END, email = COALESCE($5, email), marketing_opt_in = COALESCE($6, marketing_opt_in)
    WHERE id = $1 RETURNING *`, [req.customer.id, d.name ?? null, d.phone ?? null, d.avatar ?? null, d.email ?? null, d.marketingOptIn ?? null]);
  res.json(publicCustomer(c));
});

router.post('/me/change-password', requireCustomer, limiter(10), async (req, res) => {
  const d = validate(z.object({ currentPassword: z.string().max(128), newPassword: password }).strict(), req.body);
  if (!(await verifyPassword(d.currentPassword, req.customer.password_hash || DUMMY_HASH))) throw new HttpError(400, 'Your current password is incorrect.');
  await query('UPDATE customers SET password_hash = $2 WHERE id = $1', [req.customer.id, await hashPassword(d.newPassword)]);
  await query('UPDATE customer_sessions SET revoked = true WHERE customer_id = $1 AND id <> $2', [req.customer.id, req.csid]);
  await audit(req, 'customer.password_changed', req.customer.email);
  res.json({ ok: true });
});

// Right to erasure: personal data is removed, anonymised order history is kept for accounting.
router.delete('/me', requireCustomer, limiter(5), async (req, res) => {
  const d = validate(z.object({ password: z.string().max(128) }).strict(), req.body);
  if (!(await verifyPassword(d.password, req.customer.password_hash || DUMMY_HASH))) throw new HttpError(400, 'Your password is incorrect.');
  await tx(async (t) => {
    const id = req.customer.id;
    await t.query('DELETE FROM customer_sessions WHERE customer_id = $1', [id]);
    await t.query('DELETE FROM interaction_events WHERE customer_id = $1', [id]);
    await t.query('DELETE FROM wishlist_items WHERE customer_id = $1', [id]);
    await t.query('DELETE FROM cart_items WHERE customer_id = $1', [id]);
    await t.query(`UPDATE customers SET status = 'deleted', name = 'Deleted shopper', email = $2, phone = NULL, avatar = NULL, password_hash = NULL WHERE id = $1`,
      [id, `deleted-${id}@deleted.invalid`]);
  });
  await audit(req, 'customer.deleted', req.customer.id);
  res.json({ ok: true });
});

export default router;
