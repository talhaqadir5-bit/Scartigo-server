import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { notFound, errorHandler } from './middleware/errors.js';
import { requireAuth } from './middleware/staffAuth.js';
import { maintenanceGate } from './middleware/maintenance.js';
import adminAuth from './routes/admin/auth.js';
import adminCatalog from './routes/admin/catalog.js';
import adminOps from './routes/admin/operations.js';
import adminInsights from './routes/admin/insights.js';
import adminStaff from './routes/admin/staff.js';
import mobileAuth from './routes/mobile/auth.js';
import mobileShop from './routes/mobile/shop.js';
import mobileOrders, { stripeWebhook } from './routes/mobile/orders.js';

export function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');          // no nested objects from query strings
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => { req.id = crypto.randomUUID(); res.set('X-Request-Id', req.id); next(); });
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: config.prod ? { maxAge: 15552000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
  }));
  const SITE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
  app.use((req, res, next) => {
    const api = req.path.startsWith('/api') || req.path.startsWith('/v1');
    res.setHeader('Content-Security-Policy', api ? "default-src 'none'; frame-ancestors 'none'" : SITE_CSP);
    if (api) res.set('Cache-Control', 'no-store');
    next();
  });
  if (!config.prod && !config.test) app.use(morgan('dev'));

  app.get('/health', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ ok: true, db: 'up' }); } catch { res.status(503).json({ ok: false, db: 'down' }); }
  });
  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  // Stripe needs the exact raw bytes to verify the signature, so this route is registered before express.json()
  app.post('/v1/payments/webhook/stripe', express.raw({ type: 'application/json', limit: '256kb' }), stripeWebhook);

  // ======================= Mobile app API: /v1 =======================
  // Native apps send no Origin header; browser origins (Expo web) must be allow-listed. Auth is a Bearer token, no cookies.
  const mobile = express.Router();
  mobile.use(cors({
    origin: (origin, cb) => cb(null, !origin || config.appOrigins.includes(origin)),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    exposedHeaders: ['X-Total-Count', 'X-Page', 'X-Limit', 'X-Unread-Count', 'X-Request-Id'], credentials: false, maxAge: 600,
  }));
  mobile.use(express.json({ limit: '64kb' }));
  mobile.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 1500, standardHeaders: 'draft-7', legacyHeaders: false, skip: () => config.test,
    message: { error: 'Too many requests. Please slow down and try again shortly.' } }));
  mobile.get('/health', (_req, res) => res.json({ ok: true }));
  mobile.use(maintenanceGate);
  mobile.use('/auth', mobileAuth);
  mobile.use(mobileShop);
  mobile.use(mobileOrders);
  app.use('/v1', mobile);

  // ======================= Admin dashboard API: /api (unchanged contract) =======================
  const admin = express.Router();
  admin.use(cors({
    origin: config.adminOrigins, credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'], maxAge: 600,
  }));
  admin.use(express.json({ limit: '100kb' }));
  admin.use(cookieParser());
  admin.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false, skip: () => config.test,
    message: { error: 'Too many requests. Please slow down and try again shortly.' } }));
  admin.use('/auth', adminAuth);
  admin.use(requireAuth);            // everything below needs a signed-in staff member; each route checks its permission
  admin.use(adminCatalog);
  admin.use(adminOps);
  admin.use(adminInsights);
  admin.use(adminStaff);
  admin.use(notFound);
  app.use('/api', admin);

  // Production: serve the built admin dashboard from the same origin (secure SameSite=Strict cookie works)
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', config.adminClientDist);
  if (config.serveAdminClient && fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (r, f) => f.endsWith('index.html') && r.setHeader('Cache-Control', 'no-store') }));
    app.get(/^\/(?!api\/|v1\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
