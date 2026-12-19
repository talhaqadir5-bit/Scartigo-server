// Starts the real app on a throwaway database (scartigo_test) with a small demo seed.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ||= process.env.TEST_DATABASE_URL || 'postgres://postgres:devpass@127.0.0.1:5432/scartigo_test';
process.env.SEED_ADMIN_PASSWORD = 'Admin#Scartigo2026';
process.env.SEED_DEMO = 'false';
process.env.GEMINI_API_KEY = '';
process.env.OFF_LOOKUP = 'false';
process.env.PAYMENT_PROVIDER ||= 'sandbox';

const { pool, one } = await import('../src/db/pool.js');
const { migrate } = await import('../src/db/migrate.js');
const { seed } = await import('../src/db/seed.js');
const { buildApp } = await import('../src/app.js');

export const ADMIN = { email: 'admin@scartigo.com', password: 'Admin#Scartigo2026' };
export const ORIGIN = 'http://localhost:5173';

export async function start() {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate({ log: false });
  await seed({ log: false });
  const server = buildApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, db: { one, pool }, stop: async () => { server.close(); await pool.end(); } };
}

export function client(base, { admin = false } = {}) {
  let token = null; let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const h = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (token) h.authorization = `Bearer ${token}`;
    if (admin) { h['x-requested-with'] = 'scartigo-admin'; h.origin = ORIGIN; if (cookie) h.cookie = cookie; }
    const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : await r.text();
    return { status: r.status, data, headers: r.headers };
  };
  return {
    setToken: (t) => { token = t; }, get token() { return token; }, get cookie() { return cookie; },
    get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h),
    put: (p, b, h) => call('PUT', p, b, h), patch: (p, b, h) => call('PATCH', p, b, h), del: (p, h) => call('DELETE', p, undefined, h),
  };
}
