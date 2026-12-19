import { pool } from '../db/pool.js';
import { refreshAll } from '../services/recommender.js';

const r = await refreshAll();
console.log(`Recommendations refreshed: ${r.pairs} product pairs in ${r.ms} ms`);
await pool.end();
