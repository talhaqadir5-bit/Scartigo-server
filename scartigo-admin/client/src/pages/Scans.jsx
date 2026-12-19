import { useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { CheckCircle2, ScanLine, SearchX, ShoppingCart } from 'lucide-react';
import { useApi } from '../hooks/useApi.js';
import { Card, ChartTip, DataTable, Segmented, Stat, StatusBadge } from '../components/ui.jsx';
import { dateTime } from '../lib/format.js';

export default function Scans() {
  const [result, setResult] = useState(''); const [page, setPage] = useState(1);
  const s = useApi('/scans/summary'); const list = useApi('/scans', { result, page, limit: 10 });
  const d = s.data;
  return (
    <>
      <div className="page-head"><div><h1>Scan analytics</h1><p>How shoppers use the in-store scanner, and which barcodes it can’t find.</p></div></div>
      {d && <>
        <div className="grid g4" style={{ marginBottom: 16 }}>
          <Stat label="Total scans" value={d.total.toLocaleString()} icon={<ScanLine size={18} />} /><Stat label="Recognised" value={`${d.successRate}%`} icon={<CheckCircle2 size={18} />} tone="lime" />
          <Stat label="Added to cart" value={`${d.addToCartRate}%`} icon={<ShoppingCart size={18} />} tone="aqua" /><Stat label="Not found" value={d.notFound} icon={<SearchX size={18} />} /></div>
        <div className="grid g2" style={{ marginBottom: 16 }}>
          <Card title="Most scanned products"><div className="chart-box" style={{ height: 230 }}><ResponsiveContainer><BarChart data={d.topProducts} layout="vertical" margin={{ left: 10 }}>
            <XAxis type="number" hide /><YAxis type="category" dataKey="name" width={130} stroke="#6b8a7d" fontSize={12} tickLine={false} axisLine={false} /><Tooltip content={<ChartTip />} cursor={{ fill: 'rgba(255,255,255,.04)' }} /><Bar dataKey="count" name="Scans" fill="#D8F581" radius={6} barSize={14} /></BarChart></ResponsiveContainer></div></Card>
          <Card title="Barcodes not in inventory">{d.missing.length ? d.missing.map((m) => <div className="list-row" key={m.barcode}><b>{m.barcode}</b><span className="muted">scanned {m.count}×</span></div>) : <p className="muted">Every scan matched a product.</p>}
            <p className="dim" style={{ marginTop: 10 }}>Add frequent unknown barcodes in Products so shoppers don’t see “Product Not Found”.</p></Card></div></>}
      <div className="toolbar"><Segmented value={result} onChange={(v) => { setResult(v); setPage(1); }} options={[['', 'All'], ['found', 'Found'], ['not_found', 'Not found']]} /></div>
      <DataTable loading={list.loading} error={list.error} onRetry={list.reload} rows={list.data?.items} pager={list.data && { page: list.data.page, limit: list.data.limit, total: list.data.total, onPage: setPage }}
        columns={[{ key: 'createdAt', label: 'Time', render: (r) => dateTime(r.createdAt), nowrap: true }, { key: 'barcode', label: 'Barcode' }, { key: 'productName', label: 'Product' },
          { key: 'result', label: 'Result', render: (r) => <StatusBadge value={r.result} /> }, { key: 'addedToCart', label: 'Added to cart', render: (r) => (r.result === 'found' ? (r.addedToCart ? 'Yes' : 'No') : '—') }]} />
    </>
  );
}
