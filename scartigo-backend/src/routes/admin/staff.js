// Admin: staff & roles, audit log (read-only), store settings.
import { Router } from 'express';
import { z } from 'zod';
import { one, many, query, tx } from '../../db/pool.js';
import { requirePerm } from '../../middleware/staffAuth.js';
import { HttpError, validate, qs, pageOf, paged, likeEsc } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { hashPassword, randomPassword, publicUser } from '../../lib/security.js';
import { getSettings, invalidateSettings, publicSettings } from '../../lib/settings.js';
import { ROLES, ROLE_KEYS } from '../../rbac/permissions.js';

const router = Router();
const email = z.string().trim().toLowerCase().email().max(120);
const role = z.enum(ROLE_KEYS);

// ---------------- staff & roles ----------------
router.get('/staff/roles', requirePerm('staff:read'), (_req, res) =>
  res.json(ROLE_KEYS.map((k) => ({ key: k, label: ROLES[k].label, permissions: ROLES[k].permissions }))));

router.get('/staff', requirePerm('staff:read'), async (req, res) => {
  const params = []; const q = qs(req.query.q).trim();
  const w = q ? (params.push(likeEsc(q)), 'WHERE name ILIKE $1 OR email::text ILIKE $1 OR role ILIKE $1') : '';
  const pg = pageOf(req);
  const rows = await many(`SELECT *, count(*) OVER() AS total_count FROM staff_users ${w} ORDER BY created_at DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`, params);
  res.json(paged(rows.map(publicUser), rows[0]?.total_count || 0, pg));
});

// Only a super_admin may create/modify super_admins or promote anyone to super_admin (no privilege escalation).
function guardEscalation(actor, targetRole, nextRole) {
  if ((targetRole === 'super_admin' || nextRole === 'super_admin') && actor.role !== 'super_admin')
    throw new HttpError(403, 'Only a Super Admin can manage Super Admin accounts.');
}
const superCount = async (c = { one }) => Number((await c.one(`SELECT count(*) n FROM staff_users WHERE role = 'super_admin' AND status = 'active'`)).n);

router.post('/staff', requirePerm('staff:write'), async (req, res) => {
  const d = validate(z.object({ name: z.string().trim().min(2).max(80), email, role }).strict(), req.body);
  guardEscalation(req.user, null, d.role);
  if (await one('SELECT 1 FROM staff_users WHERE email = $1', [d.email]))
    throw new HttpError(422, 'Please check the highlighted fields.', [{ path: 'email', message: 'This email already has an account' }]);
  const temp = randomPassword();
  const u = await one(`INSERT INTO staff_users (name, email, role, password_hash, must_change_password) VALUES ($1,$2,$3,$4,true) RETURNING *`,
    [d.name, d.email, d.role, await hashPassword(temp)]);
  await audit(req, 'staff.create', u.email, { role: u.role });
  res.status(201).json({ user: publicUser(u), temporaryPassword: temp }); // shown once, never stored in plain text
});

router.patch('/staff/:id', requirePerm('staff:write'), async (req, res) => {
  const d = validate(z.object({ name: z.string().trim().min(2).max(80), role, status: z.enum(['active', 'suspended']) }).partial().strict(), req.body);
  const next = await tx(async (c) => {
    const u = await c.one('SELECT * FROM staff_users WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!u) throw new HttpError(404, 'Staff member not found.');
    guardEscalation(req.user, u.role, d.role);
    if (u.id === req.user.id && (d.role || d.status)) throw new HttpError(409, 'You cannot change your own role or status.');
    if (u.role === 'super_admin' && ((d.role !== undefined && d.role !== 'super_admin') || d.status === 'suspended') && (await superCount(c)) <= 1)
      throw new HttpError(409, 'There must always be at least one active Super Admin.');
    const n = await c.one('UPDATE staff_users SET name = COALESCE($2, name), role = COALESCE($3, role), status = COALESCE($4, status) WHERE id = $1 RETURNING *',
      [u.id, d.name ?? null, d.role ?? null, d.status ?? null]);
    if (d.status === 'suspended' || (d.role && d.role !== u.role)) await c.query('UPDATE staff_sessions SET revoked = true WHERE user_id = $1', [u.id]); // force re-auth
    return n;
  });
  await audit(req, 'staff.update', next.email, d);
  res.json(publicUser(next));
});

router.post('/staff/:id/reset-password', requirePerm('staff:write'), async (req, res) => {
  const u = await one('SELECT * FROM staff_users WHERE id = $1', [req.params.id]);
  if (!u) throw new HttpError(404, 'Staff member not found.');
  guardEscalation(req.user, u.role, null);
  if (u.id === req.user.id) throw new HttpError(409, 'Use Settings → Security to change your own password.');
  const temp = randomPassword();
  await query('UPDATE staff_users SET password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id, await hashPassword(temp)]);
  await query('UPDATE staff_sessions SET revoked = true WHERE user_id = $1', [u.id]);
  await audit(req, 'staff.reset_password', u.email);
  res.json({ temporaryPassword: temp });
});

router.post('/staff/:id/unlock', requirePerm('staff:write'), async (req, res) => {
  const u = await one('UPDATE staff_users SET failed_logins = 0, locked_until = NULL WHERE id = $1 RETURNING email', [req.params.id]);
  if (!u) throw new HttpError(404, 'Staff member not found.');
  await audit(req, 'staff.unlock', u.email);
  res.json({ ok: true });
});

router.delete('/staff/:id', requirePerm('staff:write'), async (req, res) => {
  const u = await tx(async (c) => {
    const x = await c.one('SELECT * FROM staff_users WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!x) throw new HttpError(404, 'Staff member not found.');
    guardEscalation(req.user, x.role, null);
    if (x.id === req.user.id) throw new HttpError(409, 'You cannot delete your own account.');
    if (x.role === 'super_admin' && (await superCount(c)) <= 1) throw new HttpError(409, 'There must always be at least one active Super Admin.');
    await c.query('DELETE FROM staff_users WHERE id = $1', [x.id]);
    return x;
  });
  await audit(req, 'staff.delete', u.email);
  res.json({ ok: true });
});

// ---------------- audit log (append-only: no write/delete endpoints exist) ----------------
router.get('/audit', requirePerm('audit:read'), async (req, res) => {
  const where = []; const params = [];
  const a = qs(req.query.action);
  if (a) { params.push(a.replace(/[\\%_]/g, (m) => '\\' + m) + '%'); where.push(`action LIKE $${params.length}`); }
  const q = qs(req.query.q).trim();
  if (q) { params.push(likeEsc(q)); where.push(`(actor_name ILIKE $${params.length} OR action ILIKE $${params.length} OR target ILIKE $${params.length})`); }
  const pg = pageOf(req);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [rows, cnt] = await Promise.all([
    many(`SELECT * FROM audit_log ${w} ORDER BY created_at DESC, id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`, params),
    one(`SELECT count(*) n FROM audit_log ${w}`, params),
  ]);
  res.json(paged(rows.map((r) => ({ id: String(r.id), actorId: r.actor_id, actorName: r.actor_name, actorRole: r.actor_role, actorType: r.actor_type,
    action: r.action, target: r.target, meta: r.meta, ip: r.ip, ua: r.ua, createdAt: r.created_at })), cnt.n, pg));
});

// ---------------- store settings ----------------
const settingsSchema = z.object({
  storeName: z.string().trim().min(2).max(80),
  currency: z.string().trim().min(1).max(8),
  taxRate: z.coerce.number().min(0).max(50),
  lowStockDefault: z.coerce.number().int().min(0).max(1000),
  sessionTimeoutMin: z.coerce.number().int().min(5).max(120),
  enforceMfa: z.boolean(),
  maintenanceMode: z.boolean(),
}).strict();
router.get('/settings', requirePerm('settings:read'), async (_req, res) => res.json(publicSettings(await getSettings())));
router.put('/settings', requirePerm('settings:write'), async (req, res) => {
  const d = validate(settingsSchema, req.body);
  const s = await one(`UPDATE store_settings SET store_name=$1, currency=$2, tax_rate=$3, low_stock_default=$4, session_timeout_min=$5, enforce_mfa=$6, maintenance_mode=$7
    WHERE id = 1 RETURNING *`, [d.storeName, d.currency, d.taxRate, d.lowStockDefault, d.sessionTimeoutMin, d.enforceMfa, d.maintenanceMode]);
  invalidateSettings();
  await audit(req, 'settings.update', 'Store settings', d);
  res.json(publicSettings(s));
});

export default router;
