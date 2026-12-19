// PostgreSQL connection pool + small helpers. All SQL in the project is parameterised ($1, $2…);
// user input is never concatenated into a query string.
import pg from 'pg';
import { config } from '../config.js';

// NUMERIC -> JS number (money values are well inside double precision), BIGINT counts -> number
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  statement_timeout: 15000,
  ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
});
pool.on('error', (e) => console.error('[db] idle client error', e.message));

export const query = (text, params) => pool.query(text, params);
export const one = async (text, params) => (await pool.query(text, params)).rows[0] || null;
export const many = async (text, params) => (await pool.query(text, params)).rows;

// Run fn inside a transaction. fn receives a client with the same query/one/many helpers.
export async function tx(fn) {
  const client = await pool.connect();
  const c = {
    query: (t, p) => client.query(t, p),
    one: async (t, p) => (await client.query(t, p)).rows[0] || null,
    many: async (t, p) => (await client.query(t, p)).rows,
  };
  try {
    await client.query('BEGIN');
    const out = await fn(c);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
