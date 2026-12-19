import { useState } from 'react';
import { PackagePlus } from 'lucide-react';
import api, { errMsg, fieldErrors } from '../lib/api.js';
import { useApi, useDebounced } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Badge, Btn, DataTable, Field, Input, Modal, Segmented, SearchBox, Select, Stat, ErrorBox, useToast, Card } from '../components/ui.jsx';
import { dateTime, label } from '../lib/format.js';
import { Boxes, AlertTriangle, PackageX, Layers } from 'lucide-react';

export default function Inventory() {
  const { can } = useAuth(); const toast = useToast();
  const [tab, setTab] = useState('stock'); const [q, setQ] = useState(''); const dq = useDebounced(q);
  const [status, setStatus] = useState(''); const [page, setPage] = useState(1); const [adj, setAdj] = useState(null);
  const stock = useApi('/inventory', { q: dq, status, page, limit: 10 });
  const mv = useApi('/inventory/movements', { page, limit: 10 }, [tab]);
  const s = stock.data?.summary;

  return (
    <>
      <div className="page-head"><div><h1>Inventory</h1><p>Track stock levels and record every adjustment.</p></div>
        <Segmented value={tab} onChange={(v) => { setTab(v); setPage(1); }} options={[['stock', 'Stock levels'], ['moves', 'Movement history']]} /></div>
      {s && <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Products" value={s.total} icon={<Boxes size={18} />} /><Stat label="Units in stock" value={s.units.toLocaleString()} icon={<Layers size={18} />} tone="lime" />
        <Stat label="Low stock" value={s.low} icon={<AlertTriangle size={18} />} /><Stat label="Out of stock" value={s.out} icon={<PackageX size={18} />} tone="aqua" /></div>}
      {tab === 'stock' ? (
        <>
          <div className="toolbar"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search by name or barcode…" />
            <Select aria-label="Filter" style={{ width: 170 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All levels</option><option value="low">Low stock</option><option value="out">Out of stock</option><option value="ok">Healthy</option></Select></div>
          <DataTable loading={stock.loading} error={stock.error} onRetry={stock.reload} rows={stock.data?.items}
            pager={stock.data && { page: stock.data.page, limit: stock.data.limit, total: stock.data.total, onPage: setPage }}
            columns={[
              { key: 'name', label: 'Product', render: (r) => <div><b>{r.name}</b><span className="dim">{r.brand} · {r.barcode}</span></div> }, { key: 'category', label: 'Category' },
              { key: 'stock', label: 'On hand', render: (r) => <div style={{ minWidth: 120 }}><b>{r.stock}</b><div className="bar"><i style={{ width: `${Math.min(100, (r.stock / Math.max(r.lowStockThreshold * 4, 1)) * 100)}%` }} /></div></div> },
              { key: 'state', label: 'Level', render: (r) => <Badge tone={r.state === 'ok' ? 'ok' : r.state === 'low' ? 'warn' : 'bad'}>{r.state === 'ok' ? 'Healthy' : r.state === 'low' ? 'Low' : 'Out'}</Badge> },
              ...(can('inventory:write') ? [{ key: 'a', label: '', right: true, stop: true, render: (r) => <Btn size="sm" icon={<PackagePlus size={15} />} onClick={() => setAdj(r)}>Adjust</Btn> }] : [])]} />
        </>
      ) : (
        <DataTable loading={mv.loading} error={mv.error} rows={mv.data?.items} pager={mv.data && { page: mv.data.page, limit: mv.data.limit, total: mv.data.total, onPage: setPage }}
          empty={<div className="empty"><b>No adjustments yet</b><p>Stock changes made here will be listed.</p></div>}
          columns={[{ key: 'productName', label: 'Product' }, { key: 'delta', label: 'Change', render: (r) => <Badge tone={r.delta > 0 ? 'ok' : 'bad'}>{r.delta > 0 ? '+' : ''}{r.delta}</Badge> },
            { key: 'ba', label: 'Before → after', render: (r) => `${r.before} → ${r.after}` }, { key: 'reason', label: 'Reason', render: (r) => label(r.reason) }, { key: 'by', label: 'By' }, { key: 'createdAt', label: 'When', render: (r) => dateTime(r.createdAt) }]} />
      )}
      {adj && <Adjust item={adj} onClose={() => setAdj(null)} onDone={() => { setAdj(null); stock.reload(); toast('Stock updated'); }} />}
    </>
  );
}

function Adjust({ item, onClose, onDone }) {
  const [delta, setDelta] = useState(''); const [reason, setReason] = useState('restock'); const [err, setErr] = useState(''); const [fe, setFe] = useState({}); const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(''); setFe({});
    try { await api.post(`/inventory/${item.id}/adjust`, { delta: Number(delta), reason }); onDone(); } catch (e) { setErr(errMsg(e)); setFe(fieldErrors(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Adjust stock — ${item.name}`} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={busy || !delta} onClick={save}>Save adjustment</Btn></>}>
      <p className="muted">Currently <b>{item.stock}</b> units. Use a negative number to remove stock.</p>
      {err && !fe.delta && <ErrorBox message={err} />}
      <div className="form-grid"><Field label="Change (units)" error={fe.delta}><Input type="number" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="e.g. 50 or -3" autoFocus /></Field>
        <Field label="Reason"><Select value={reason} onChange={(e) => setReason(e.target.value)}>{['restock', 'returned', 'damaged', 'expired', 'correction'].map((r) => <option key={r} value={r}>{label(r)}</option>)}</Select></Field></div>
    </Modal>
  );
}
