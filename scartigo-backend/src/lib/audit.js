import { query } from '../db/pool.js';

// Append-only audit trail for staff actions, sign-ins and sensitive customer events.
export async function audit(req, action, target, meta = {}) {
  const actor = req.user || null;
  const { actorName, actorType, ...rest } = meta;
  try {
    await query(
      `INSERT INTO audit_log (actor_type, actor_id, actor_name, actor_role, action, target, meta, ip, ua)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [actorType || (req.customer ? 'customer' : actor ? 'staff' : 'system'),
        actor?.id || req.customer?.id || null,
        actor?.name || req.customer?.name || actorName || 'system',
        actor?.role || null, action, target == null ? null : String(target).slice(0, 200),
        JSON.stringify(rest), req.ip, (req.get?.('user-agent') || '').slice(0, 160)]);
  } catch (e) {
    console.error('[audit] failed to write', action, e.message);
  }
}
