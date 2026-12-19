import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

// ---------- passwords ----------
export const hashPassword = (pw) => bcrypt.hash(pw, config.bcryptCost);
export const verifyPassword = (pw, hash) => bcrypt.compare(pw, hash);
// compared against when the account does not exist, so timing doesn't reveal valid emails
export const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.bcryptCost);

export function randomPassword(len = 18) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*-_=+'];
  const all = sets.join('');
  const pick = (s) => s[crypto.randomInt(s.length)];
  const chars = sets.map(pick);
  while (chars.length < len) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

// ---------- staff tokens (admin dashboard) ----------
const STAFF = { algorithm: 'HS256', issuer: 'scartigo-admin', audience: 'scartigo-admin' };
export const signAccess = (user, sid) => jwt.sign({ sub: user.id, role: user.role, sid }, config.accessSecret, { ...STAFF, expiresIn: config.accessTtl });
export const verifyAccess = (t) => jwt.verify(t, config.accessSecret, { algorithms: ['HS256'], issuer: STAFF.issuer, audience: STAFF.audience });
export const signMfa = (user) => jwt.sign({ sub: user.id, purpose: 'mfa' }, config.refreshSecret, { ...STAFF, expiresIn: config.mfaTtl });
export const verifyMfa = (t) => {
  const p = jwt.verify(t, config.refreshSecret, { algorithms: ['HS256'], issuer: STAFF.issuer, audience: STAFF.audience });
  if (p.purpose !== 'mfa') throw new Error('bad token purpose');
  return p;
};

// ---------- customer tokens (mobile app) ----------
const APP = { algorithm: 'HS256', issuer: 'scartigo-api', audience: 'scartigo-app' };
export const signAppAccess = (customer, sid) => jwt.sign({ sub: customer.id, sid }, config.appAccessSecret, { ...APP, expiresIn: config.appAccessTtl });
export const verifyAppAccess = (t) => jwt.verify(t, config.appAccessSecret, { algorithms: ['HS256'], issuer: APP.issuer, audience: APP.audience });

// Refresh tokens are opaque random strings; only a SHA-256 hash is stored server-side.
export const newRefreshToken = () => crypto.randomBytes(48).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const timingSafeEqualHex = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

// ---------- encryption at rest (TOTP secrets) ----------
export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', config.encKey, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
export function decrypt(blob) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', config.encKey, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// ---------- CSV export safety (formula injection) ----------
export function csvCell(v) {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const publicUser = (u) => u && ({
  id: u.id, name: u.name, email: u.email, role: u.role, status: u.status,
  mfaEnabled: !!u.mfa_enabled, mustChangePassword: !!u.must_change_password,
  lastLoginAt: u.last_login_at || null, createdAt: u.created_at,
  locked: !!(u.locked_until && new Date(u.locked_until) > new Date()),
});
