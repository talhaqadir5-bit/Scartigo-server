import { config } from '../config.js';
export const notFound = (_req, res) => res.status(404).json({ error: 'Not found.' });
// Never leak stack traces, SQL or internals to clients.
export function errorHandler(err, req, res, _next) {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
  let status = err.status && err.status < 600 ? err.status : 500;
  let message = err.message;
  if (err.code === '23505') { status = 409; message = 'That record already exists.'; }           // unique violation
  else if (err.code === '23503') { status = 409; message = 'This record is still in use and cannot be changed.'; } // FK
  else if (err.code === '22P02') { status = 404; message = 'Not found.'; }                          // bad uuid
  else if (err.code === '23514') { status = 422; message = 'Some values are out of the allowed range.'; }
  if (status >= 500) console.error('[error]', req.method, req.originalUrl, config.prod ? err.message : err);
  res.status(status).json({
    error: status >= 500 ? 'Something went wrong on our side. Please try again.' : message,
    ...(err.code && typeof err.code === 'string' && /^[A-Z_]+$/.test(err.code) ? { code: err.code } : {}),
    ...(err.details ? { details: err.details } : {}),
  });
}
