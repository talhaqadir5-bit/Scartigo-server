import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api, { refreshSession, setToken, setOnAuthFail } from '../lib/api.js';
import { useIdleLogout } from '../hooks/useIdleLogout.js';

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('scartigo-auth') : null;

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null, permissions: [], timeout: 15, mfaSetupRequired: false });
  const [notice, setNotice] = useState('');

  const apply = useCallback((d) => {
    if (d.accessToken) setToken(d.accessToken);
    setState({ loading: false, user: d.user, permissions: d.permissions, timeout: d.sessionTimeoutMin, mfaSetupRequired: d.mfaSetupRequired });
  }, []);
  const clear = useCallback((msg = '') => {
    setToken(null);
    setState({ loading: false, user: null, permissions: [], timeout: 15, mfaSetupRequired: false });
    if (msg) setNotice(msg);
  }, []);

  // restore the session on page load via the httpOnly refresh cookie
  useEffect(() => {
    refreshSession().then(apply).catch(() => clear());
    setOnAuthFail(() => clear('Your session has ended. Please sign in again.'));
    if (channel) channel.onmessage = (e) => e.data === 'logout' && clear('You were signed out in another tab.');
  }, [apply, clear]);

  const login = async (email, password) => {
    const { data } = await api.post('/auth/login', { email, password });
    if (data.mfaRequired) return data;
    apply(data); setNotice(''); return data;
  };
  const verifyMfa = async (mfaToken, code) => { const { data } = await api.post('/auth/mfa', { mfaToken, code }); apply(data); setNotice(''); };
  const logout = useCallback(async (msg) => {
    try { await api.post('/auth/logout'); } catch { /* cookie is cleared server-side when reachable */ }
    channel?.postMessage('logout');
    clear(msg || '');
  }, [clear]);
  const reloadMe = async () => { const { data } = await api.get('/auth/me'); apply(data); };

  useIdleLogout(state.timeout, () => logout('You were signed out after a period of inactivity.'), !!state.user);

  const value = useMemo(() => ({
    ...state, notice, setNotice, login, verifyMfa, logout, reloadMe,
    can: (p) => state.permissions.includes('*') || state.permissions.includes(p),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [state, notice, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
