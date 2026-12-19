import { useState } from 'react';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import api, { errMsg, fieldErrors } from '../lib/api.js';
import { useApi, useDebounced } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Btn, DataTable, Field, Input, Modal, Select, SearchBox, Confirm, useToast, ErrorBox } from './ui.jsx';
import Scene3D from './three/Scene3D.jsx';

// Reusable list + create/edit/delete screen driven by configuration.
// Server remains authoritative: the permission checks here only hide buttons.
export default function CrudPage({ title, subtitle, endpoint, noun, columns, fields, defaults, perms, toForm, toPayload, filters, preview, canEdit = true, extraActions }) {
  const { can } = useAuth();
  const toast = useToast();
  const [q, setQ] = useState(''); const dq = useDebounced(q);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState({});
  const { data, loading, error, reload } = useApi(`/${endpoint}`, { q: dq, page, limit: 10, ...filter });
  const [editing, setEditing] = useState(null); // {row?}
  const [removing, setRemoving] = useState(null);
  const canWrite = can(perms.write), canDel = can(perms.del || perms.write);

  const cols = [...columns, ...(canWrite || canDel ? [{ key: '_a', label: '', right: true, stop: true, render: (r) => (
    <div className="row" style={{ justifyContent: 'flex-end' }}>
      {extraActions?.(r, reload)}
      {canWrite && canEdit && <Btn size="sm" variant="ghost" aria-label={`Edit ${r.name || r.title}`} onClick={() => setEditing({ row: r })}><Pencil size={15} /></Btn>}
      {canDel && <Btn size="sm" variant="ghost" aria-label={`Delete ${r.name || r.title}`} onClick={() => setRemoving(r)}><Trash2 size={15} /></Btn>}
    </div>) }] : [])];

  return (
    <>
      <div className="page-head">
        <div><h1>{title}</h1><p>{subtitle}</p></div>
        {canWrite && <Btn variant="primary" icon={<Plus size={17} />} onClick={() => setEditing({})}>Add {noun}</Btn>}
      </div>
      <div className="toolbar">
        <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder={`Search ${title.toLowerCase()}…`} />
        {filters?.(filter, (f) => { setFilter(f); setPage(1); })}
      </div>
      <DataTable columns={cols} rows={data?.items} loading={loading} error={error} onRetry={reload}
        pager={data && { page: data.page, limit: data.limit, total: data.total, onPage: setPage }} />
      {editing && <FormModal {...{ noun, fields, defaults, toForm, toPayload, preview, endpoint }} row={editing.row}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); toast(`${noun} saved`); }} />}
      {removing && <Confirm danger title={`Delete ${noun.toLowerCase()}?`} confirmText="Delete" text={`“${removing.name || removing.title}” will be permanently removed. This is recorded in the audit log.`}
        onClose={() => setRemoving(null)} onConfirm={async () => {
          try { await api.delete(`/${endpoint}/${removing.id}`); toast(`${noun} deleted`); setRemoving(null); reload(); } catch (e) { toast(errMsg(e), 'err'); setRemoving(null); }
        }} />}
    </>
  );
}

function FormModal({ noun, fields, defaults, toForm, toPayload, preview, endpoint, row, onClose, onSaved }) {
  const [f, setF] = useState(() => (row ? (toForm ? toForm(row) : { ...row }) : { ...defaults }));
  const [errs, setErrs] = useState({}); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const visible = fields.filter((x) => !x.showIf || x.showIf(f));

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(''); setErrs({});
    try {
      const body = toPayload ? toPayload(f) : f;
      if (row) await api.patch(`/${endpoint}/${row.id}`, body); else await api.post(`/${endpoint}`, body);
      onSaved();
    } catch (x) { setErrs(fieldErrors(x)); setErr(errMsg(x)); } finally { setBusy(false); }
  };

  return (
    <Modal wide={fields.length > 6} title={`${row ? 'Edit' : 'Add'} ${noun.toLowerCase()}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Save changes'}</Btn></>}>
      <form onSubmit={submit} className="stack" noValidate>
        {err && <ErrorBox message={err} />}
        {preview && <div className="preview3d"><Scene3D kind="product" category={f.category} color={preview(f)} /></div>}
        <div className="form-grid">
          {visible.map((x) => (
            <Field key={x.name} label={x.label} hint={x.hint} error={errs[x.name]} className={x.full ? 'span2' : ''}>
              {x.type === 'select' ? <Select value={f[x.name] ?? ''} invalid={errs[x.name]} onChange={(e) => set(x.name, e.target.value)}>{x.options.map((o) => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}</Select>
                : x.type === 'textarea' ? <textarea className="textarea" value={f[x.name] ?? ''} onChange={(e) => set(x.name, e.target.value)} maxLength={x.max || 1000} />
                : x.type === 'checkbox' ? <span className="check"><input type="checkbox" checked={!!f[x.name]} onChange={(e) => set(x.name, e.target.checked)} /> {x.checkLabel || 'Enabled'}</span>
                : <Input type={x.type || 'text'} value={f[x.name] ?? ''} invalid={errs[x.name]} min={x.min} max={x.max} step={x.step} maxLength={x.maxLength || 200}
                    onChange={(e) => set(x.name, e.target.value)} autoComplete="off" />}
            </Field>
          ))}
        </div>
      </form>
    </Modal>
  );
}
