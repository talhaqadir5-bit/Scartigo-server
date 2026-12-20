import 'dotenv/config';
import crypto from 'node:crypto';

const env = process.env.NODE_ENV || 'development';
const prod = env === 'production';
const test = env === 'test';

function secret(name, devFallback, minLen = 32) {
  const v = process.env[name];
  if (v) {
    if (v.length < minLen) throw new Error(`${name} must be at least ${minLen} characters`);
    return v;
  }
  if (prod) throw new Error(`Missing required environment variable ${name}`);
  return devFallback;
}
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

const encKey = process.env.ENCRYPTION_KEY
  ? Buffer.from(process.env.ENCRYPTION_KEY, 'base64')
  : prod ? null : crypto.createHash('sha256').update('dev-only-encryption-key').digest();
if (!encKey) throw new Error('Missing required environment variable ENCRYPTION_KEY');
if (encKey.length !== 32) throw new Error('ENCRYPTION_KEY must decode to exactly 32 bytes');

const paymentProvider = process.env.PAYMENT_PROVIDER || (process.env.STRIPE_SECRET_KEY ? 'stripe' : 'sandbox');
if (!['sandbox', 'stripe'].includes(paymentProvider)) throw new Error('PAYMENT_PROVIDER must be "sandbox" or "stripe"');
if (prod && paymentProvider === 'sandbox' && process.env.ALLOW_SANDBOX_PAYMENTS !== 'true')
  throw new Error('The sandbox payment provider is disabled in production. Configure Stripe, or set ALLOW_SANDBOX_PAYMENTS=true for a staging deployment.');
if (paymentProvider === 'stripe' && !process.env.STRIPE_SECRET_KEY) throw new Error('PAYMENT_PROVIDER=stripe needs STRIPE_SECRET_KEY');
if (prod && paymentProvider === 'stripe' && !process.env.STRIPE_WEBHOOK_SECRET) throw new Error('Missing STRIPE_WEBHOOK_SECRET');
if (paymentProvider === 'stripe' && !/^pk_(test|live)_/.test(process.env.STRIPE_PUBLISHABLE_KEY || ''))
  throw new Error('PAYMENT_PROVIDER=stripe needs STRIPE_PUBLISHABLE_KEY (pk_test_... or pk_live_...): the app uses it for the secure card form');
if (paymentProvider === 'stripe' && process.env.STRIPE_SECRET_KEY && !/^(sk|rk)_(test|live)_/.test(process.env.STRIPE_SECRET_KEY))
  throw new Error('STRIPE_SECRET_KEY must be a secret (sk_...) or restricted (rk_...) key');
if (prod && paymentProvider === 'stripe' && /_test_/.test(process.env.STRIPE_SECRET_KEY || '') !== /_test_/.test(process.env.STRIPE_PUBLISHABLE_KEY || ''))
  throw new Error('STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY must both be test keys or both be live keys');

export const config = {
  env, prod, test,
  port: Number(process.env.PORT || 4000),
  host: process.env.HOST || '0.0.0.0',
  databaseUrl: process.env.DATABASE_URL || 'postgres://postgres:devpass@127.0.0.1:5432/scartigo',
  databaseSsl: process.env.DATABASE_SSL === 'true',
  dbPoolMax: Number(process.env.DB_POOL_MAX || 20),
  // Admin dashboard (browser) origins: CORS + CSRF origin check for cookie endpoints.
  // ADMIN_ORIGIN may list several, comma-separated (e.g. the Vercel site). On Render the dashboard is also
  // served by this same service, so its public URL (RENDER_EXTERNAL_URL) is always allowed too.
  adminOrigins: [...new Set([
    ...list(process.env.ADMIN_ORIGIN || process.env.CLIENT_ORIGIN),
    ...list(process.env.RENDER_EXTERNAL_URL),
  ].map((o) => o.replace(/\/+$/, '')))].concat(
    process.env.ADMIN_ORIGIN || process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL ? [] : ['http://localhost:5173']),
  // Extra browser origins allowed to call the mobile API (Expo web / dev). Native apps send no Origin.
  appOrigins: list(process.env.APP_ORIGINS || (prod ? '' : 'http://localhost:8081,http://localhost:19006')),
  serveAdminClient: process.env.SERVE_ADMIN_CLIENT ? process.env.SERVE_ADMIN_CLIENT === 'true' : prod,
  adminClientDist: process.env.ADMIN_CLIENT_DIST || '../scartigo-admin/client/dist',
  trustProxy: Number(process.env.TRUST_PROXY || 0),
  seedDemo: process.env.SEED_DEMO !== 'false',

  // ---- staff (admin) auth ----
  accessSecret: secret('JWT_ACCESS_SECRET', 'dev-only-access-secret-do-not-use-in-prod-0001'),
  refreshSecret: secret('JWT_REFRESH_SECRET', 'dev-only-refresh-secret-do-not-use-in-prod-0002'),
  accessTtl: '15m',
  mfaTtl: '5m',
  refreshTtlMs: 7 * 24 * 60 * 60 * 1000,
  maxFailedLogins: 5,
  lockoutMs: 15 * 60 * 1000,
  bcryptCost: test ? 4 : 12,
  seedAdminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@scartigo.com',
  seedAdminPassword: process.env.SEED_ADMIN_PASSWORD || '',

  // ---- customer (mobile app) auth: separate secret + audience so tokens never cross over ----
  appAccessSecret: secret('APP_JWT_SECRET', 'dev-only-app-access-secret-do-not-use-in-prod-03'),
  appAccessTtl: '15m',
  appRefreshTtlMs: 30 * 24 * 60 * 60 * 1000,
  encKey,

  // ---- AI ----
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  geminiTimeoutMs: Number(process.env.GEMINI_TIMEOUT_MS || 20000),

  // ---- payments ----
  paymentProvider,
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
  currency: 'PKR',

  // ---- barcode fallback lookup (Open Food Facts) ----
  offLookup: process.env.OFF_LOOKUP !== 'false',
  offBaseUrl: process.env.OFF_BASE_URL || 'https://world.openfoodfacts.org',
  offUserAgent: process.env.OFF_USER_AGENT || 'ScartigoBackend/1.0 (+https://scartigo.app)',

  recsRefreshMinutes: Number(process.env.RECS_REFRESH_MINUTES || 30),
};
