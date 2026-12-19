import { config } from './config.js';
import { pool, one } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { seed } from './db/seed.js';
import { buildApp } from './app.js';
import { startJobs } from './jobs/scheduler.js';

await migrate();
if (!(await one('SELECT 1 FROM staff_users LIMIT 1'))) await seed();

const server = buildApp().listen(config.port, config.host, () =>
  console.log(`\nScartigo API ready on http://localhost:${config.port}  (${config.env})\n  mobile app  -> /v1\n  admin       -> /api\n`));
startJobs();

const shutdown = () => { server.close(() => pool.end().finally(() => process.exit(0))); setTimeout(() => process.exit(0), 8000).unref(); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
