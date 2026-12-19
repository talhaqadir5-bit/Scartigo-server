import { useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Banknote, Bot, Package, ReceiptText, ScanLine, ShoppingBasket, Users } from 'lucide-react';
import { useApi } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { money, num, compact, ago } from '../lib/format.js';
import { Card, ChartTip, DataTable, ErrorBox, Segmented, Skeleton, Stat, StatusBadge } from '../components/ui.jsx';
import Scene3D from '../components/three/Scene3D.jsx';

const AX = { stroke: '#6b8a7d', fontSize: 12, tickLine: false, axisLine: false };

export default function Dashboard() {
  const { user } = useAuth();
  const [days, setDays] = useState(30);
  const { data: d, loading, error, reload } = useApi('/analytics/overview', { days });
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card hero">
        <div className="hero-copy">
          <span className="chip"><b>Live</b> store overview</span>
          <h1>{greet}, {user.name.split(' ')[0]}.</h1>
          <p className="muted">{d ? <>You’ve had <b style={{ color: 'var(--lime)' }}>{num(d.kpis.orders.value)}</b> orders and <b style={{ color: 'var(--orange)' }}>{money(d.kpis.revenue.value)}</b> in sales over the last {days} days.</> : 'Loading your store…'}</p>
          <div className="chips">{d && <><span className="chip">{num(d.kpis.scans.value)} scans</span><span className="chip">{num(d.kpis.aiChats.value)} Scart chats</span><span className="chip">{d.kpis.lowStock.value} low-stock items</span></>}</div>
        </div>
        <Scene3D kind="hero" />
      </section>

      <div className="row between wrap"><h2>Performance</h2><Segmented value={days} onChange={setDays} options={[[7, '7 days'], [30, '30 days'], [90, '90 days']]} /></div>
      {error && <ErrorBox message={error} onRetry={reload} />}
      {loading && !d ? <Skeleton rows={6} /> : d && (
        <>
          <div className="grid g4">
            <Stat label="Revenue" value={money(d.kpis.revenue.value)} delta={d.kpis.revenue.delta} icon={<Banknote size={18} />} />
            <Stat label="Orders" value={num(d.kpis.orders.value)} delta={d.kpis.orders.delta} icon={<ReceiptText size={18} />} tone="lime" />
            <Stat label="Average basket" value={money(d.kpis.avgOrder.value)} delta={d.kpis.avgOrder.delta} icon={<ShoppingBasket size={18} />} tone="aqua" />
            <Stat label="Product scans" value={num(d.kpis.scans.value)} delta={d.kpis.scans.delta} icon={<ScanLine size={18} />} />
          </div>

          <div className="grid g-main">
            <Card title="Revenue and scans">
              <div className="chart-box"><ResponsiveContainer>
                <AreaChart data={d.series} margin={{ left: -10, right: 6, top: 6 }}>
                  <defs>
                    <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FF9E20" stopOpacity={0.5} /><stop offset="1" stopColor="#FF9E20" stopOpacity={0} /></linearGradient>
                    <linearGradient id="scn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#D8F581" stopOpacity={0.35} /><stop offset="1" stopColor="#D8F581" stopOpacity={0} /></linearGradient>
                  </defs>
                  <CartesianGrid stroke="rgba(255,255,255,.06)" vertical={false} />
                  <XAxis dataKey="date" {...AX} tickFormatter={(v) => v.slice(5)} minTickGap={24} />
                  <YAxis yAxisId="l" {...AX} tickFormatter={compact} /><YAxis yAxisId="r" orientation="right" hide />
                  <Tooltip content={<ChartTip fmt={(v) => num(v)} />} />
                  <Area yAxisId="l" type="monotone" dataKey="revenue" name="Revenue (Rs.)" stroke="#FF9E20" strokeWidth={2.4} fill="url(#rev)" />
                  <Area yAxisId="r" type="monotone" dataKey="scans" name="Scans" stroke="#D8F581" strokeWidth={1.8} fill="url(#scn)" />
                </AreaChart></ResponsiveContainer></div>
            </Card>
            <Card title="Sales by category">
              <div className="chart-box"><ResponsiveContainer>
                <PieChart><Pie data={d.categorySales} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="86%" paddingAngle={2} stroke="none">
                  {d.categorySales.map((c) => <Cell key={c.name} fill={c.color} />)}</Pie><Tooltip content={<ChartTip fmt={money} />} /></PieChart></ResponsiveContainer></div>
              <div className="chips">{d.categorySales.slice(0, 4).map((c) => <span key={c.name} className="chip"><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: c.color, marginRight: 6 }} />{c.name}</span>)}</div>
            </Card>
          </div>

          <div className="grid g3">
            <Card title="Top products (units)">
              <div className="chart-box" style={{ height: 230 }}><ResponsiveContainer>
                <BarChart data={d.topProducts} layout="vertical" margin={{ left: 10, right: 10 }}>
                  <XAxis type="number" hide /><YAxis type="category" dataKey="name" width={110} {...AX} tickFormatter={(v) => (v.length > 15 ? v.slice(0, 14) + '…' : v)} />
                  <Tooltip content={<ChartTip />} cursor={{ fill: 'rgba(255,255,255,.04)' }} /><Bar dataKey="units" name="Units" fill="#FF9E20" radius={6} barSize={14} /></BarChart></ResponsiveContainer></div>
            </Card>
            <Card title="Live scan feed" action={<span className="pulse" title="Live" />}>
              {d.liveScans.map((s) => (
                <div className="list-row" key={s.id}><div style={{ minWidth: 0 }}><b style={{ fontWeight: 600 }}>{s.productName}</b><div className="dim" style={{ fontSize: 12.5 }}>{s.barcode} · {ago(s.createdAt)}</div></div><StatusBadge value={s.result} /></div>))}
            </Card>
            <Card title="Payment methods">
              {d.paymentMix.map((p) => { const t = d.paymentMix.reduce((s, x) => s + x.value, 0); return (
                <div key={p.name} style={{ marginBottom: 14 }}><div className="row between"><span>{p.name}</span><b>{Math.round((p.value / t) * 100)}%</b></div><div className="bar"><i style={{ width: `${(p.value / t) * 100}%` }} /></div></div>); })}
              <div className="alert info" style={{ marginTop: 6 }}><Users size={16} /> {num(d.kpis.customers.value)} active customers · <Package size={16} /> {d.kpis.lowStock.value} low-stock</div>
            </Card>
          </div>

          <Card title="Recent orders">
            <DataTable rows={d.recentOrders} columns={[
              { key: 'orderNo', label: 'Order', render: (r) => <b>{r.orderNo}</b> }, { key: 'customerName', label: 'Customer' },
              { key: 'total', label: 'Total', render: (r) => money(r.total) }, { key: 'paymentStatus', label: 'Payment', render: (r) => <StatusBadge value={r.paymentStatus} /> },
              { key: 'createdAt', label: 'When', render: (r) => ago(r.createdAt) }]} />
          </Card>
        </>
      )}
    </div>
  );
}
