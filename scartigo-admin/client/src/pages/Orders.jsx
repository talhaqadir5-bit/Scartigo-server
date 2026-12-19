import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import api, { errMsg, fieldErrors } from '../lib/api.js';
import { useApi, useDebounced } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Btn, DataTable, Field, Input, Modal, SearchBox, Select, StatusBadge, useToast, ErrorBox, Skeleton } from '../components/ui.jsx';
import { dateTime, money } from '../lib/format.js';

export function OrderDrawer({ id, onClose, onChanged }) {
  const { can } = useAuth(); const toast = useToast();
  const { data: o, loading, error, reload } = useApi(`/orders/${id}`);
  const [refund, setRefund] = useState(false); const [reason, setReason] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const doRefund = async () => {
    setBusy(true); setErr('');
    try { await api.post(`/orders/${id}/refund`, { reason }); toast('Order refunded'); setRefund(false); reload(); onChanged?.(); } catch (e) { setErr(fieldErrors(e).reason || errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal side title={o ? `Order ${o.orderNo}` : 'Order'} onClose={onClose}>
      {loading && !o ? <Skeleton /> : error ? <ErrorBox message={error} onRetry={reload} /> : o && (
        <>
          <div className="row wrap"><StatusBadge value={o.status} /><StatusBadge value={o.paymentStatus} /><span className="muted">{dateTime(o.createdAt)}</span></div>
          <div className="receipt">
            <div className="row between"><b>Digital receipt</b><span className="dim">{o.customerName}</span></div>
            {o.items.map((i) => <div className="ln" key={i.productId}><span>{i.name} <span className="dim">×{i.quantity}</span></span><span>{money(i.lineTotal)}</span></div>)}
            <div className="ln dim" style={{ borderTop: '1px dashed var(--line)', paddingTop: 8 }}><span>Subtotal</span><span>{money(o.subtotal)}</span></div>
            <div className="ln dim"><span>Discount</span><span>−{money(o.discount)}</span></div>
            <div className="ln tot"><span>Total</span><span>{money(o.total)}</span></div>
            <div className="dim">Paid with {o.paymentMethod}</div>
          </div>
          {o.refundReason && <div className="alert warn">Refunded by {o.refundedBy}: {o.refundReason}</div>}
          {can('orders:refund') && o.paymentStatus === 'paid' && <Btn variant="danger" icon={<Undo2 size={16} />} onClick={() => setRefund(true)}>Refund order</Btn>}
        </>)}
      {refund && <Modal title="Refund this order?" onClose={() => setRefund(false)} footer={<><Btn onClick={() => setRefund(false)}>Cancel</Btn><Btn variant="danger" disabled={busy} onClick={doRefund}>Refund {o && money(o.total)}</Btn></>}>
        <Field label="Reason (kept in the audit log)" error={err}><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus /></Field></Modal>}
    </Modal>
  );
}

export default function Orders() {
  const [q, setQ] = useState(''); const dq = useDebounced(q); const [status, setStatus] = useState(''); const [page, setPage] = useState(1); const [sel, setSel] = useState(null);
  const { data, loading, error, reload } = useApi('/orders', { q: dq, status, page, limit: 10 });
  return (
    <>
      <div className="page-head"><div><h1>Orders</h1><p>Every checkout completed in the Scartigo app.</p></div></div>
      <div className="toolbar"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search order number or customer…" />
        <Select aria-label="Status" style={{ width: 160 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option><option value="completed">Completed</option><option value="refunded">Refunded</option><option value="cancelled">Cancelled</option></Select></div>
      <DataTable loading={loading} error={error} onRetry={reload} rows={data?.items} onRow={(r) => setSel(r.id)} pager={data && { page: data.page, limit: data.limit, total: data.total, onPage: setPage }}
        columns={[{ key: 'orderNo', label: 'Order', render: (r) => <b>{r.orderNo}</b> }, { key: 'customerName', label: 'Customer' }, { key: 'items', label: 'Items', render: (r) => r.items.reduce((s, i) => s + i.quantity, 0) },
          { key: 'total', label: 'Total', render: (r) => <b>{money(r.total)}</b> }, { key: 'paymentMethod', label: 'Method' }, { key: 'status', label: 'Status', render: (r) => <StatusBadge value={r.status} /> }, { key: 'createdAt', label: 'Date', render: (r) => dateTime(r.createdAt), nowrap: true }]} />
      {sel && <OrderDrawer id={sel} onClose={() => setSel(null)} onChanged={reload} />}
    </>
  );
}
