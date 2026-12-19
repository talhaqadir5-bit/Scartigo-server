import { useState } from 'react';
import { Download } from 'lucide-react';
import { downloadCsv, errMsg } from '../lib/api.js';
import { useApi } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Btn, Card, DataTable, Segmented, useToast } from '../components/ui.jsx';

const TYPES = [['sales', 'Sales', 'Every order with totals, discounts and payment method.'], ['products', 'Products', 'Catalog with prices, discounts and stock.'], ['inventory', 'Inventory', 'Stock level and low-stock state per product.'], ['scans', 'Scans', 'Each barcode scan and whether it was found.'], ['customers', 'Customers', 'Shopper list (requires customer access).']];

export default function Reports() {
  const { can } = useAuth(); const toast = useToast();
  const [type, setType] = useState('sales'); const [days, setDays] = useState(30); const [busy, setBusy] = useState(false);
  const { data, loading, error, reload } = useApi(`/reports/${type}`, { days });
  const meta = TYPES.find((t) => t[0] === type);
  const exp = async () => { setBusy(true); try { await downloadCsv(`/reports/${type}`, { days, format: 'csv' }); toast('Report downloaded'); } catch (e) { toast(errMsg(e), 'err'); } finally { setBusy(false); } };
  return (
    <>
      <div className="page-head"><div><h1>Reports</h1><p>Preview and export store data as CSV. Exports are recorded in the audit log.</p></div>
        <Btn variant="primary" icon={<Download size={16} />} disabled={busy || !data?.total} onClick={exp}>{busy ? 'Preparing…' : 'Export CSV'}</Btn></div>
      <div className="grid g3" style={{ marginBottom: 16 }}>{TYPES.filter(([k]) => k !== 'customers' || can('customers:read')).map(([k, name, text]) => (
        <button key={k} className="card" style={{ textAlign: 'left', cursor: 'pointer', borderColor: type === k ? 'var(--orange)' : undefined, boxShadow: type === k ? 'var(--glow)' : undefined }} onClick={() => setType(k)} aria-pressed={type === k}><h3>{name}</h3><p className="muted" style={{ marginTop: 4 }}>{text}</p></button>))}</div>
      <Card title={`${meta[1]} preview`} action={['sales', 'scans'].includes(type) && <Segmented value={days} onChange={setDays} options={[[7, '7 days'], [30, '30 days'], [90, '90 days']]} />}>
        <p className="muted" style={{ marginBottom: 12 }}>{data ? `${data.total.toLocaleString()} rows will be exported. Showing the first ${data.rows.length}.` : ' '}</p>
        <DataTable loading={loading} error={error} onRetry={reload} rows={data?.rows.map((r, i) => ({ key: i, r }))}
          columns={(data?.head || ['…']).map((h, i) => ({ key: h, label: h, render: (row) => String(row.r?.[i] ?? '') }))} />
      </Card>
    </>
  );
}
