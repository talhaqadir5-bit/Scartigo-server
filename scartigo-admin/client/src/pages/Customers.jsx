import { useState } from 'react';
import { Ban, CheckCircle2 } from 'lucide-react';
import api, { errMsg } from '../lib/api.js';
import { useApi, useDebounced } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Btn, DataTable, Modal, SearchBox, Select, StatusBadge, useToast, Skeleton, ErrorBox } from '../components/ui.jsx';
import { dateOnly, dateTime, money } from '../lib/format.js';

export default function Customers() {
  const { can } = useAuth(); const toast = useToast();
  const [q, setQ] = useState(''); const dq = useDebounced(q); const [status, setStatus] = useState(''); const [page, setPage] = useState(1); const [sel, setSel] = useState(null);
  const { data, loading, error, reload } = useApi('/customers', { q: dq, status, page, limit: 10, sort: 'totalSpent' });
  const detail = useApi(sel ? `/customers/${sel}` : '/customers/none', undefined, [sel]);
  const d = sel ? detail.data : null;
  const toggle = async () => {
    try { await api.patch(`/customers/${d.id}`, { status: d.status === 'active' ? 'blocked' : 'active' }); toast(d.status === 'active' ? 'Customer blocked' : 'Customer unblocked'); detail.reload(); reload(); } catch (e) { toast(errMsg(e), 'err'); }
  };
  return (
    <>
      <div className="page-head"><div><h1>Customers</h1><p>Shoppers using the Scartigo mobile app.</p></div></div>
      <div className="toolbar"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search name, email or phone…" />
        <Select aria-label="Status" style={{ width: 150 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option><option value="active">Active</option><option value="blocked">Blocked</option></Select></div>
      <DataTable loading={loading} error={error} onRetry={reload} rows={data?.items} onRow={(r) => setSel(r.id)} pager={data && { page: data.page, limit: data.limit, total: data.total, onPage: setPage }}
        columns={[{ key: 'name', label: 'Customer', render: (r) => <div className="cell-main"><span className="avatar">{r.name.split(' ').map((x) => x[0]).slice(0, 2).join('')}</span><div><b>{r.name}</b><span className="dim">{r.email}</span></div></div> },
          { key: 'orderCount', label: 'Orders' }, { key: 'totalSpent', label: 'Total spent', render: (r) => <b>{money(r.totalSpent)}</b> }, { key: 'createdAt', label: 'Joined', render: (r) => dateOnly(r.createdAt) }, { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> }]} />
      {sel && <Modal side title="Customer" onClose={() => setSel(null)}>
        {detail.loading && !d ? <Skeleton /> : detail.error ? <ErrorBox message={detail.error} /> : d && (<>
          <div className="row"><span className="avatar" style={{ width: 52, height: 52, fontSize: 18 }}>{d.name.split(' ').map((x) => x[0]).slice(0, 2).join('')}</span><div><h2>{d.name}</h2><span className="muted">{d.email} · {d.phone}</span></div></div>
          <div className="row wrap"><StatusBadge value={d.status} /><span className="chip">Favourite: <b>{d.favourite}</b></span><span className="chip">Joined {dateOnly(d.createdAt)}</span></div>
          <h3>Recent orders</h3>
          {d.orders.length ? d.orders.slice(0, 6).map((o) => <div className="list-row" key={o.id}><div><b>{o.orderNo}</b><div className="dim">{dateTime(o.createdAt)}</div></div><div className="row"><b>{money(o.total)}</b><StatusBadge value={o.paymentStatus} /></div></div>) : <p className="muted">No orders yet.</p>}
          {can('customers:write') && <Btn variant={d.status === 'active' ? 'danger' : 'primary'} icon={d.status === 'active' ? <Ban size={16} /> : <CheckCircle2 size={16} />} onClick={toggle}>{d.status === 'active' ? 'Block customer' : 'Unblock customer'}</Btn>}
        </>)}</Modal>}
    </>
  );
}
