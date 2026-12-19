import { useCallback, useEffect, useRef, useState } from 'react';
import api, { errMsg } from '../lib/api.js';

// Small data hook: { data, loading, error, reload }. Ignores stale responses.
export function useApi(path, params, deps = []) {
  const [state, set] = useState({ data: null, loading: true, error: '' });
  const seq = useRef(0);
  const key = JSON.stringify(params || {});
  const load = useCallback(async () => {
    const id = ++seq.current;
    set((s) => ({ ...s, loading: true, error: '' }));
    try {
      const r = await api.get(path, { params });
      if (id === seq.current) set({ data: r.data, loading: false, error: '' });
    } catch (e) {
      if (id === seq.current) set({ data: null, loading: false, error: errMsg(e) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key, ...deps]);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load };
}

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
