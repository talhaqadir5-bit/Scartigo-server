import { useEffect, useState } from 'react';
import { KeyRound, Laptop, LogOut, ShieldCheck, Smartphone } from 'lucide-react';
import api, { errMsg, fieldErrors } from '../lib/api.js';
import { useApi } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Badge, Btn, Card, ErrorBox, Field, Input, Segmented, Skeleton, useToast } from '../components/ui.jsx';
import { ago } from '../lib/format.js';

const strength = (p) => [p.length >= 12, /[a-z]/.test(p), /[A-Z]/.test(p), /\d/.test(p), /[^A-Za-z0-9]/.test(p)];

export default function Settings() {
  const { user, can, mfaSetupRequired } = useAuth();
  const [tab, setTab] = useState('security');
  return (
    <>
      <div className="page-head"><div><h1>Settings</h1><p>Your account security{can('settings:read') ? ' and store configuration' : ''}.</p></div>
        {can('settings:read') && <Segmented value={tab} onChange={setTab} options={[['security', 'My security'], ['store', 'Store']]} />}</div>
      {user.mustChangePassword && <div className="alert warn" style={{ marginBottom: 16 }} role="alert"><KeyRound size={18} /> You’re using a temporary password. Choose a new one to continue.</div>}
      {mfaSetupRequired && <div className="alert warn" style={{ marginBottom: 16 }} role="alert"><ShieldCheck size={18} /> Your role requires two-factor authentication. Turn it on below to continue.</div>}
      {tab === 'security' ? <div className="grid g2"><div className="stack"><Password /><TwoFactor /></div><Sessions /></div> : <Store />}
    </>
  );
}

function Password() {
  const { reloadMe } = useAuth(); const toast = useToast();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', confirm: '' }); const [fe, setFe] = useState({}); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const ok = strength(f.newPassword);
  const save = async (e) => {
    e.preventDefault(); setErr(''); setFe({});
    if (f.newPassword !== f.confirm) return setFe({ confirm: 'Passwords don’t match' });
    setBusy(true);
    try { await api.post('/auth/change-password', { currentPassword: f.currentPassword, newPassword: f.newPassword }); setF({ currentPassword: '', newPassword: '', confirm: '' }); toast('Password changed. Other devices were signed out.'); await reloadMe(); }
    catch (x) { setFe(fieldErrors(x)); setErr(errMsg(x)); } finally { setBusy(false); }
  };
  return (
    <Card title="Change password"><form className="stack" onSubmit={save} noValidate>
      {err && <ErrorBox message={err} />}
      <input type="text" autoComplete="username" hidden readOnly />
      <Field label="Current password" error={fe.currentPassword}><Input type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} maxLength={128} /></Field>
      <Field label="New password" error={fe.newPassword}><Input type="password" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} maxLength={128} /></Field>
      <div className="chips">{['12+ characters', 'lowercase', 'UPPERCASE', 'number', 'symbol'].map((t, i) => <span key={t} className="chip" style={{ color: ok[i] ? 'var(--ok)' : undefined }}>{ok[i] ? '✓' : '○'} {t}</span>)}</div>
      <Field label="Confirm new password" error={fe.confirm}><Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} maxLength={128} /></Field>
      <Btn type="submit" variant="primary" disabled={busy || !ok.every(Boolean)}>Update password</Btn></form></Card>
  );
}

function TwoFactor() {
  const { user, reloadMe } = useAuth(); const toast = useToast();
  const [setup, setSetup] = useState(null); const [code, setCode] = useState(''); const [pw, setPw] = useState(''); const [off, setOff] = useState(false); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const run = async (fn, ok) => { setBusy(true); setErr(''); try { await fn(); toast(ok); setSetup(null); setOff(false); setCode(''); setPw(''); await reloadMe(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  return (
    <Card title="Two-factor authentication" action={<Badge tone={user.mfaEnabled ? 'ok' : 'warn'}>{user.mfaEnabled ? 'On' : 'Off'}</Badge>}>
      <div className="stack">
        <p className="muted">Adds a 6-digit code from an authenticator app (Google Authenticator, Authy, 1Password) to every sign-in.</p>
        {err && <ErrorBox message={err} />}
        {!user.mfaEnabled && !setup && <Btn icon={<Smartphone size={16} />} onClick={async () => { try { const r = await api.post('/auth/mfa/setup'); setSetup(r.data); } catch (e) { setErr(errMsg(e)); } }}>Set up authenticator</Btn>}
        {setup && <div className="stack"><div className="row wrap" style={{ alignItems: 'flex-start' }}><img src={setup.qr} alt="QR code for your authenticator app" width="170" height="170" style={{ borderRadius: 12, background: '#fff' }} />
          <div className="grow"><p className="muted">Scan the QR code, or enter this key manually:</p><code style={{ wordBreak: 'break-all' }}>{setup.secret}</code></div></div>
          <Field label="Enter the 6-digit code to confirm"><Input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
          <Btn variant="primary" disabled={busy || code.length !== 6} onClick={() => run(() => api.post('/auth/mfa/enable', { code }), 'Two-factor authentication is on')}>Turn on</Btn></div>}
        {user.mfaEnabled && !off && <Btn variant="danger" onClick={() => setOff(true)}>Turn off two-factor</Btn>}
        {off && <div className="stack"><Field label="Password"><Input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          <Field label="Current 6-digit code"><Input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
          <div className="row"><Btn onClick={() => setOff(false)}>Cancel</Btn><Btn variant="danger" disabled={busy || code.length !== 6 || !pw} onClick={() => run(() => api.post('/auth/mfa/disable', { password: pw, code }), 'Two-factor authentication is off')}>Turn off</Btn></div></div>}
      </div>
    </Card>
  );
}

function Sessions() {
  const { logout } = useAuth(); const toast = useToast();
  const { data, loading, error, reload } = useApi('/auth/sessions');
  const revoke = async (id) => { try { await api.delete(`/auth/sessions/${id}`); toast('Device signed out'); reload(); } catch (e) { toast(errMsg(e), 'err'); } };
  const device = (ua = '') => (/mobile|android|iphone/i.test(ua) ? <Smartphone size={18} /> : <Laptop size={18} />);
  const name = (ua = '') => `${/Edg/.test(ua) ? 'Edge' : /Chrome/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'Browser'} on ${/Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'unknown OS'}`;
  return (
    <Card title="Active sessions" action={<Btn size="sm" icon={<LogOut size={15} />} onClick={async () => { try { await api.post('/auth/logout-all'); } catch { /* ignore */ } logout('You were signed out of all devices.'); }}>Sign out everywhere</Btn>}>
      {loading ? <Skeleton rows={3} /> : error ? <ErrorBox message={error} onRetry={reload} /> : data.map((s) => (
        <div className="list-row" key={s.id}><div className="row">{device(s.ua)}<div><b>{name(s.ua)}</b> {s.current && <Badge tone="ok">This device</Badge>}<div className="dim">{s.ip} · active {ago(s.lastUsedAt)}</div></div></div>
          {!s.current && <Btn size="sm" variant="danger" onClick={() => revoke(s.id)}>Sign out</Btn>}</div>))}
    </Card>
  );
}

function Store() {
  const { can } = useAuth(); const toast = useToast(); const { data, loading, error, reload } = useApi('/settings');
  const [f, setF] = useState(null); const [fe, setFe] = useState({}); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const ro = !can('settings:write');
  useEffect(() => { if (data) setF(data); }, [data]);
  if (loading || !f) return error ? <ErrorBox message={error} onRetry={reload} /> : <Skeleton rows={6} />;
  const save = async () => {
    setBusy(true); setErr(''); setFe({});
    try { const { storeName, currency, taxRate, lowStockDefault, sessionTimeoutMin, enforceMfa, maintenanceMode } = f; await api.put('/settings', { storeName, currency, taxRate: Number(taxRate), lowStockDefault: Number(lowStockDefault), sessionTimeoutMin: Number(sessionTimeoutMin), enforceMfa, maintenanceMode }); toast('Settings saved'); reload(); }
    catch (e) { setFe(fieldErrors(e)); setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Card title="Store configuration"><div className="stack">
      {err && <ErrorBox message={err} />}{ro && <div className="alert info">Only a Super Admin can change these settings.</div>}
      <div className="form-grid">
        <Field label="Store name" error={fe.storeName}><Input disabled={ro} value={f.storeName} onChange={s('storeName')} /></Field>
        <Field label="Currency symbol" error={fe.currency}><Input disabled={ro} value={f.currency} onChange={s('currency')} maxLength={8} /></Field>
        <Field label="Tax rate (%)" error={fe.taxRate}><Input disabled={ro} type="number" min="0" max="50" value={f.taxRate} onChange={s('taxRate')} /></Field>
        <Field label="Default low-stock alert" error={fe.lowStockDefault}><Input disabled={ro} type="number" min="0" value={f.lowStockDefault} onChange={s('lowStockDefault')} /></Field>
        <Field label="Auto sign-out after (minutes)" error={fe.sessionTimeoutMin} hint="Applies to everyone at next sign-in"><Input disabled={ro} type="number" min="5" max="120" value={f.sessionTimeoutMin} onChange={s('sessionTimeoutMin')} /></Field></div>
      <label className="check"><input type="checkbox" disabled={ro} checked={f.enforceMfa} onChange={(e) => setF({ ...f, enforceMfa: e.target.checked })} /> Require two-factor authentication for Super Admins and Admins</label>
      <label className="check"><input type="checkbox" disabled={ro} checked={f.maintenanceMode} onChange={(e) => setF({ ...f, maintenanceMode: e.target.checked })} /> Maintenance mode (pauses checkout in the app)</label>
      {!ro && <Btn variant="primary" disabled={busy} onClick={save}>Save settings</Btn>}</div></Card>
  );
}
