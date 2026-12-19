import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, Lock, ScanLine, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { errMsg } from '../lib/api.js';
import { Btn, ErrorBox, Field, Input } from '../components/ui.jsx';
import { Logo } from '../components/Layout.jsx';
import Scene3D from '../components/three/Scene3D.jsx';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function Login() {
  const { login, verifyMfa, user, notice } = useAuth();
  const nav = useNavigate(); const loc = useLocation();
  const [email, setEmail] = useState(''); const [pw, setPw] = useState(''); const [show, setShow] = useState(false);
  const [mfa, setMfa] = useState(null); const [code, setCode] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;

  const go = () => nav(loc.state?.from && loc.state.from !== '/login' ? loc.state.from : '/', { replace: true });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (!email.trim()) return setErr('Enter your work email.');
    if (!EMAIL.test(email.trim())) return setErr('That email doesn’t look right.');
    if (!pw) return setErr('Enter your password.');
    setBusy(true);
    try {
      const r = await login(email.trim(), pw);
      setPw('');
      if (r.mfaRequired) setMfa(r.mfaToken); else go();
    } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };
  const verify = async (e) => {
    e.preventDefault(); setErr('');
    if (!/^\d{6}$/.test(code)) return setErr('Enter the 6-digit code from your authenticator app.');
    setBusy(true);
    try { await verifyMfa(mfa, code); go(); } catch (x) {
      setErr(errMsg(x)); setCode('');
      if (x?.response?.status === 401 && /expired|sign in again/i.test(errMsg(x))) setMfa(null);
    } finally { setBusy(false); }
  };

  return (
    <div className="login">
      <Scene3D kind="login" />
      <div className="login-copy">
        <div className="row"><Logo size={44} /><b style={{ font: '700 20px var(--font-display)', letterSpacing: '.04em' }}>SCARTIGO</b></div>
        <h1>Run every aisle from one console.</h1>
        <p>Live sales, scans, stock and Scart AI conversations for your smart mart, in one secure place.</p>
        <div className="chips" style={{ marginTop: 22 }}>
          <span className="chip"><b>Scan</b> → Add → Pay</span><span className="chip">Role-based access</span><span className="chip">Two-factor ready</span>
        </div>
      </div>

      <form className="login-card" onSubmit={mfa ? verify : submit} noValidate aria-labelledby="t">
        <div>
          <h2 id="t">{mfa ? 'Verify it’s you' : 'Sign in to admin'}</h2>
          <p className="muted" style={{ marginTop: 4 }}>{mfa ? 'Open your authenticator app and enter the current code.' : 'Authorised Scartigo staff only.'}</p>
        </div>
        {notice && !err && <div className="alert info" role="status">{notice}</div>}
        {err && <ErrorBox message={err} />}
        {!mfa ? (
          <>
            <Field label="Work email"><Input type="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@scartigo.com" maxLength={120} /></Field>
            <Field label="Password">
              <div style={{ position: 'relative' }}>
                <Input type={show ? 'text' : 'password'} autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="••••••••••••" maxLength={128} style={{ paddingRight: 44 }} />
                <button type="button" className="btn ghost icon" style={{ position: 'absolute', right: 4, top: 3 }} onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff size={17} /> : <Eye size={17} />}</button>
              </div>
            </Field>
            <Btn type="submit" variant="primary" disabled={busy} icon={<Lock size={16} />}>{busy ? 'Signing in…' : 'Sign in'}</Btn>
          </>
        ) : (
          <>
            <Field label="6-digit code"><Input className="input code-input" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="000000" /></Field>
            <Btn type="submit" variant="primary" disabled={busy} icon={<ShieldCheck size={16} />}>{busy ? 'Verifying…' : 'Verify and continue'}</Btn>
            <Btn variant="ghost" onClick={() => { setMfa(null); setCode(''); setErr(''); }}>Use a different account</Btn>
          </>
        )}
        <div className="secure"><ScanLine size={15} /> Sessions are encrypted, rate-limited and logged.</div>
      </form>
    </div>
  );
}
