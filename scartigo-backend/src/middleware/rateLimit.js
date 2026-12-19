import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config.js';

// Per-shopper limit (falls back to the client IP, IPv6-safe) for authenticated mobile endpoints.
export const perMinute = (limit, message = 'You are doing that too quickly. Please slow down.') => rateLimit({
  windowMs: 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false, skip: () => config.test,
  keyGenerator: (req) => (req.customer?.id ? `c:${req.customer.id}` : ipKeyGenerator(req.ip || '')),
  message: { error: message },
});
