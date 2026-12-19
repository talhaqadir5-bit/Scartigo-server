import axios from 'axios';

// The access token lives ONLY in memory (never localStorage/sessionStorage), so XSS cannot read a stored token
// and a page reload simply performs a silent refresh using the httpOnly cookie.
let accessToken = null;
let onAuthFail = () => {};
export const setToken = (t) => { accessToken = t; };
export const setOnAuthFail = (fn) => { onAuthFail = fn; };

const HEADERS = { 'X-Requested-With': 'scartigo-admin' };
const api = axios.create({ baseURL: '/api', withCredentials: true, headers: HEADERS, timeout: 20000 });

api.interceptors.request.use((c) => {
  if (accessToken) c.headers.Authorization = `Bearer ${accessToken}`;
  return c;
});

let pending = null;
export function refreshSession() {
  pending ??= axios.post('/api/auth/refresh', {}, { withCredentials: true, headers: HEADERS })
    .then((r) => { setToken(r.data.accessToken); return r.data; })
    .finally(() => { pending = null; });
  return pending;
}

api.interceptors.response.use((r) => r, async (err) => {
  const cfg = err.config;
  if (err.response?.status === 401 && cfg && !cfg._retry && !cfg.url.startsWith('/auth/')) {
    cfg._retry = true;
    try {
      await refreshSession();
      cfg.headers.Authorization = `Bearer ${accessToken}`;
      return api(cfg);
    } catch { onAuthFail(); }
  }
  return Promise.reject(err);
});

export const errMsg = (e) => e?.response?.data?.error || (e?.code === 'ERR_NETWORK' ? 'Cannot reach the server. Check your connection.' : 'Something went wrong. Please try again.');
export const fieldErrors = (e) => Object.fromEntries((e?.response?.data?.details || []).map((d) => [d.path || '_', d.message]));

export async function downloadCsv(path, params) {
  const r = await api.get(path, { params, responseType: 'blob' });
  const url = URL.createObjectURL(r.data);
  const a = Object.assign(document.createElement('a'), { href: url, download: (r.headers['content-disposition'] || '').match(/filename="(.+?)"/)?.[1] || 'report.csv' });
  document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
}
export default api;
