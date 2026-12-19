import { useState } from 'react';
import { Copy, KeyRound, Plus, Trash2, Unlock } from 'lucide-react';
import api, { errMsg, fieldErrors } from '../lib/api.js';
import { useApi, useDebounced } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Badge, Btn, Card, Confirm, DataTable, ErrorBox, Field, Input, Modal, SearchBox, Select, StatusBadge, useToast } from '../components/ui.jsx';
import { dateTime } from '../lib/format.js';

export default function Staff() {
  const { can, user: me } = useAuth(); const toast = useToast(); const write = can('staff:write');
  const [q, setQ] = useState(''); const dq = useDebounced(q); const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useApi('/staff', { q: dq, page, limit: 10 }); const roles = useApi('/staff/roles');
  const [form, setForm] = useState(null); const [del, setDel] = useState(null); const [secret, setSecret] = useState(null);
  const label = (k) => roles.data?.find((r) => r.key === k)?.label || k;
  const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); reload(); return r; } catch (e) { toast(errMsg(e), 'err'); } };

  return (
    <>
      <div className="page-head"><div><h1>Staff & roles</h1><p>Who can sign in, and what each role is allowed to do.</p></div>
        {write && <Btn variant="primary" icon={<Plus size={17} />} onClick={() => setForm({})}>Add staff member</Btn>}</div>
      <div className="toolbar"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search staff…" /></div>
      <DataTable loading={loading} error={error} onRetry={reload} rows={data?.items} pager={data && { page: data.page, limit: data.limit, total: data.total, onPage: setPage }}
        columns={[
          { key: 'name', label: 'Member', render: (r) => <div className="cell-main"><span className="avatar">{r.name.split(' ').map((x) => x[0]).slice(0, 2).join('')}</span><div><b>{r.name}{r.id === me.id && <span className="dim"> (you)</span>}</b><span className="dim">{r.email}</span></div></div> },
          { key: 'role', label: 'Role', render: (r) => <Badge tone="brand">{label(r.role)}</Badge> },
          { key: 'status', label: 'Status', render: (r) => <div className="row wrap"><StatusBadge value={r.locked ? 'locked' : r.status} />{r.mfaEnabled && <Badge tone="info">2FA</Badge>}</div> },
          { key: 'lastLoginAt', label: 'Last sign-in', render: (r) => (r.lastLoginAt ? dateTime(r.lastLoginAt) : 'Never') },
          ...(write ? [{ key: 'a', label: '', right: true, stop: true, render: (r) => r.id === me.id ? null : (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              {r.locked && <Btn size="sm" variant="ghost" aria-label="Unlock" title="Unlock account" onClick={() => act(() => api.post(`/staff/${r.id}/unlock`), 'Account unlocked')}><Unlock size={15} /></Btn>}
              <Btn size="sm" variant="ghost" aria-label="Reset password" title="Reset password" onClick={async () => { const x = await act(() => api.post(`/staff/${r.id}/reset-password`)); if (x) setSecret({ name: r.name, pw: x.data.temporaryPassword }); }}><KeyRound size={15} /></Btn>
              <Btn size="sm" variant="ghost" onClick={() => setForm({ row: r })}>Edit</Btn>
              <Btn size="sm" variant="ghost" aria-label="Delete" onClick={() => setDel(r)}><Trash2 size={15} /></Btn></div>) }] : [])]} />

      <Card title="What each role can do" style={{ marginTop: 18 }}>
        <div className="grid g3">{roles.data?.map((r) => <div key={r.key} className="card" style={{ padding: 14 }}><b>{r.label}</b><p className="dim" style={{ marginTop: 6, lineHeight: 1.7 }}>{r.permissions.includes('*') ? 'Full access, including staff, settings and security.' : [...new Set(r.permissions.map((p) => p.split(':')[0]))].join(' · ')}</p></div>)}</div>
      </Card>

      {form && <StaffForm row={form.row} roles={roles.data || []} me={me} onClose={() => setForm(null)} onSaved={(x) => { setForm(null); reload(); if (x?.temporaryPassword) setSecret({ name: x.user.name, pw: x.temporaryPassword }); else toast('Saved'); }} />}
      {del && <Confirm danger title="Remove staff member?" confirmText="Remove" text={`${del.name} will lose access immediately and be signed out everywhere.`} onClose={() => setDel(null)} onConfirm={async () => { await act(() => api.delete(`/staff/${del.id}`), 'Staff member removed'); setDel(null); }} />}
      {secret && <Modal title="Temporary password" onClose={() => setSecret(null)} footer={<Btn variant="primary" onClick={() => setSecret(null)}>Done</Btn>}>
        <p className="muted">Share this with {secret.name} through a secure channel. It is shown only once, and they must change it at first sign-in.</p>
        <div className="receipt row between"><code style={{ fontSize: 16, wordBreak: 'break-all' }}>{secret.pw}</code><Btn size="sm" icon={<Copy size={15} />} onClick={() => { navigator.clipboard?.writeText(secret.pw); toast('Copied'); }}>Copy</Btn></div></Modal>}
    </>
  );
}

function StaffForm({ row, roles, me, onClose, onSaved }) {
  const [f, setF] = useState({ name: row?.name || '', email: row?.email || '', role: row?.role || 'store_manager', status: row?.status || 'active' });
  const [fe, setFe] = useState({}); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const allowed = roles.filter((r) => me.role === 'super_admin' || r.key !== 'super_admin');
  const save = async () => {
    setBusy(true); setErr(''); setFe({});
    try { const r = row ? await api.patch(`/staff/${row.id}`, { name: f.name, role: f.role, status: f.status }) : await api.post('/staff', { name: f.name, email: f.email, role: f.role }); onSaved(row ? null : r.data); }
    catch (e) { setFe(fieldErrors(e)); setErr(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={row ? 'Edit staff member' : 'Add staff member'} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={busy} onClick={save}>{row ? 'Save changes' : 'Create account'}</Btn></>}>
      {err && <ErrorBox message={err} />}
      <div className="form-grid">
        <Field label="Full name" error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Work email" error={fe.email}><Input type="email" disabled={!!row} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Role" error={fe.role}><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{allowed.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</Select></Field>
        {row && <Field label="Status"><Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="active">Active</option><option value="suspended">Suspended</option></Select></Field>}
      </div>
      {!row && <div className="alert info">A strong temporary password is generated for you. The new member must change it at first sign-in.</div>}
    </Modal>
  );
}
