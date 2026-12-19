import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { refreshAll } from '../services/recommender.js';

// Background maintenance. Uses a Postgres advisory lock so only one API instance runs each job.
async function locked(key, fn) {
  const c = await pool.connect();
  try {
    const { rows } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [key]);
    if (!rows[0].ok) return;
    try { await fn(); } finally { await c.query('SELECT pg_advisory_unlock($1)', [key]); }
  } finally { c.release(); }
}

export async function runRecommendationRefresh() {
  await locked(91001, async () => {
    const r = await refreshAll();
    if (!config.test) console.log(`[jobs] recommendations refreshed: ${r.pairs} product pairs in ${r.ms} ms`);
  });
}

async function cleanup() {
  await locked(91002, async () => {
    await pool.query(`DELETE FROM staff_sessions WHERE expires_at < now() - interval '7 days' OR (revoked AND updated_at < now() - interval '7 days')`);
    await pool.query(`DELETE FROM customer_sessions WHERE expires_at < now() - interval '7 days' OR (revoked AND updated_at < now() - interval '7 days')`);
    await pool.query(`DELETE FROM password_resets WHERE created_at < now() - interval '2 days'`);
    await pool.query(`DELETE FROM payment_webhook_events WHERE received_at < now() - interval '30 days'`);
    // release stock held by orders that were never paid (e.g. app closed during 3-D Secure)
    const { rows } = await pool.query(`SELECT o.id, p.provider, p.provider_ref FROM orders o JOIN payments p ON p.order_id = o.id
        WHERE o.status = 'pending' AND p.provider <> 'counter' AND o.created_at < now() - interval '30 minutes'`);
    const { markFailed, settleCapturedPayment } = await import('../services/orders.js');
    const { providerFor } = await import('../services/payments/index.js');
    for (const r of rows) {
      if (r.provider === 'stripe' && r.provider_ref) {
        // ask Stripe first: the shopper may have finished paying; otherwise make sure it can't be charged later
        const pi = await providerFor('stripe').retrieve(r.provider_ref).catch(() => null);
        if (!pi) continue;                                   // Stripe unreachable: try again next run
        if (pi.status === 'succeeded') { await settleCapturedPayment(r.id, { providerRef: r.provider_ref, cardBrand: pi.cardBrand, cardLast4: pi.last4, method: 'card' }); continue; }
        if (pi.status === 'processing') continue;
        if (pi.status !== 'canceled') await providerFor('stripe').cancel(r.provider_ref).catch((e) => console.error('[jobs] stripe cancel failed:', e.message));
      }
      await markFailed(r.id, 'Payment was not completed in time.');
    }
    // unpaid counter orders expire at the end of the day
    const { rows: counter } = await pool.query(`SELECT o.id FROM orders o JOIN payments p ON p.order_id = o.id
        WHERE o.status = 'pending' AND p.provider = 'counter' AND o.created_at < now() - interval '12 hours'`);
    for (const r of counter) await markFailed(r.id, 'Not paid at the counter.');
  });
}

export function startJobs() {
  const safe = (fn, name) => () => fn().catch((e) => console.error(`[jobs] ${name} failed:`, e.message));
  setTimeout(safe(runRecommendationRefresh, 'recommendations'), 3000).unref();
  setInterval(safe(runRecommendationRefresh, 'recommendations'), config.recsRefreshMinutes * 60 * 1000).unref();
  setInterval(safe(cleanup, 'cleanup'), 5 * 60 * 1000).unref();
}
