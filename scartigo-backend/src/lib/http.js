import { z } from 'zod';

export class HttpError extends Error {
  constructor(status, message, details, code) { super(message); this.status = status; this.details = details; this.code = code; }
}
// Express 5 forwards rejected promises to the error handler; kept for readability at call sites.
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Query values are always coerced to plain strings (blocks ?q[$ne]=x style injection)
export const qs = (v, d = '') => (typeof v === 'string' ? v.slice(0, 120) : d);
export const qn = (v, d, min, max) => {
  const n = Number.parseInt(typeof v === 'string' ? v : '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
export function pageOf(req, defLimit = 10, maxLimit = 100) {
  const page = qn(req.query.page, 1, 1, 100000);
  const limit = qn(req.query.limit, defLimit, 1, maxLimit);
  return { page, limit, offset: (page - 1) * limit };
}
export const paged = (items, total, { page, limit }) => ({ items, total, page, limit });

export const validate = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    throw new HttpError(422, 'Please check the highlighted fields.',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
};
export const uuid = z.string().uuid();
export const isUuid = (v) => uuid.safeParse(v).success;
// LIKE pattern with user text escaped
export const likeEsc = (s) => `%${s.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
