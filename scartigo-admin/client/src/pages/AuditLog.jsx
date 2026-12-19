import { useState } from 'react';
import { useApi, useDebounced } from '../hooks/useApi.js';
import { Badge, DataTable, SearchBox, Select } from '../components/ui.jsx';
import { dateTime } from '../lib/format.js';

const tone = (a) => (a.includes('failed') || a.includes('delete') || a.includes('reuse') || a.includes('refund') ? 'bad' : a.startsWith('auth') ? 'info' : 'brand');
export default function AuditLog() {
  const [q, setQ] = useState(''); const dq = useDebounced(q); const [action, setAction] = useState(''); const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useApi('/audit', { q: dq, action, page, limit: 12 });
  return (
    <>
      <div className="page-head"><div><h1>Audit log</h1><p>A tamper-resistant record of sign-ins and every change. Entries cannot be edited or deleted from the dashboard.</p></div></div>
      <div className="toolbar"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search by person, action or target…" />
        <Select aria-label="Area" style={{ width: 180 }} value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}><option value="">All activity</option>{['auth', 'products', 'inventory', 'orders', 'staff', 'settings', 'reports', 'customers', 'offers', 'notifications', 'ai'].map((a) => <option key={a} value={a}>{a[0].toUpperCase() + a.slice(1)}</option>)}</Select></div>
      <DataTable loading={loading} error={error} onRetry={reload} rows={data?.items} pager={data && { page: data.page, limit: data.limit, total: data.total, onPage: setPage }}
        columns={[{ key: 'createdAt', label: 'Time', render: (r) => dateTime(r.createdAt), nowrap: true }, { key: 'actorName', label: 'Who', render: (r) => <div><b>{r.actorName}</b><span className="dim">{r.actorRole?.replace('_', ' ') || ''}</span></div> },
          { key: 'action', label: 'Action', render: (r) => <Badge tone={tone(r.action)}>{r.action}</Badge> }, { key: 'target', label: 'Target' }, { key: 'ip', label: 'IP address', render: (r) => <span className="dim">{r.ip}</span> }]} />
    </>
  );
}
