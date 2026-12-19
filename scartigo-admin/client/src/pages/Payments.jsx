import { useState } from 'react';
import { BadgeCheck, Percent, Undo2, XOctagon } from 'lucide-react';
import { useApi } from '../hooks/useApi.js';
import { DataTable, Select, Stat, StatusBadge } from '../components/ui.jsx';
import { dateTime, money } from '../lib/format.js';
import { OrderDrawer } from './Orders.jsx';

export default function Payments() {
  const [pay, setPay] = useState(''); const [method, setMethod] = useState(''); const [page, setPage] = useState(1); const [sel, setSel] = useState(null);
  const sum = useApi('/analytics/payments');
  const { data, loading, error, reload } = useApi('/orders', { paymentStatus: pay, method, page, limit: 10 });
  const s = sum.data;
  return (
    <>
      <div className="page-head"><div><h1>Payments</h1><p>Card and wallet transactions processed through your payment gateway.</p></div></div>
      {s && <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Collected" value={money(s.paid.amount)} foot={<span className="dim">{s.paid.count} successful payments</span>} icon={<BadgeCheck size={18} />} />
        <Stat label="Success rate" value={`${s.successRate}%`} icon={<Percent size={18} />} tone="lime" />
        <Stat label="Failed" value={s.failed.count} foot={<span className="dim">{money(s.failed.amount)} not collected</span>} icon={<XOctagon size={18} />} tone="aqua" />
        <Stat label="Refunded" value={money(s.refunded.amount)} foot={<span className="dim">{s.refunded.count} refunds · {money(s.discountsGiven)} discounts given</span>} icon={<Undo2 size={18} />} /></div>}
      <div className="toolbar">
        <Select aria-label="Payment status" style={{ width: 170 }} value={pay} onChange={(e) => { setPay(e.target.value); setPage(1); }}><option value="">All payments</option><option value="paid">Paid</option><option value="failed">Failed</option><option value="refunded">Refunded</option></Select>
        <Select aria-label="Method" style={{ width: 200 }} value={method} onChange={(e) => { setMethod(e.target.value); setPage(1); }}><option value="">All methods</option><option>Debit/Credit Card</option><option>Bank Card</option><option>Other Payment Method</option></Select></div>
      <DataTable loading={loading} error={error} onRetry={reload} rows={data?.items} onRow={(r) => setSel(r.id)} pager={data && { page: data.page, limit: data.limit, total: data.total, onPage: setPage }}
        columns={[{ key: 'orderNo', label: 'Reference', render: (r) => <b>{r.orderNo}</b> }, { key: 'customerName', label: 'Customer' }, { key: 'paymentMethod', label: 'Method' },
          { key: 'total', label: 'Amount', render: (r) => <b>{money(r.total)}</b> }, { key: 'paymentStatus', label: 'Status', render: (r) => <StatusBadge value={r.paymentStatus} /> }, { key: 'createdAt', label: 'Date', render: (r) => dateTime(r.createdAt), nowrap: true }]} />
      {sel && <OrderDrawer id={sel} onClose={() => setSel(null)} onChanged={() => { reload(); sum.reload(); }} />}
    </>
  );
}
