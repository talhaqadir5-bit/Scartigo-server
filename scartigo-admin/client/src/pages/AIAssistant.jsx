import { useEffect, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Flag, MessageSquare, Plus, ThumbsUp, Timer, X } from 'lucide-react';
import api, { errMsg, fieldErrors } from '../lib/api.js';
import { useApi, useDebounced } from '../hooks/useApi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Badge, Btn, Card, ChartTip, DataTable, ErrorBox, Field, Input, Modal, SearchBox, Segmented, Select, Skeleton, Stat, useToast } from '../components/ui.jsx';
import { ago, label } from '../lib/format.js';

export default function AIAssistant() {
  const { can } = useAuth(); const toast = useToast();
  const [tab, setTab] = useState('chats'); const [q, setQ] = useState(''); const dq = useDebounced(q); const [topic, setTopic] = useState(''); const [flagged, setFlagged] = useState(''); const [page, setPage] = useState(1); const [sel, setSel] = useState(null);
  const sum = useApi('/ai/summary'); const list = useApi('/ai/chats', { q: dq, topic, flagged, page, limit: 10 });
  const detail = useApi(sel ? `/ai/chats/${sel}` : '/ai/chats/none', undefined, [sel]);
  const s = sum.data; const d = sel ? detail.data : null;

  const flag = async () => {
    try { await api.patch(`/ai/chats/${d.id}`, { flagged: !d.flagged }); toast(d.flagged ? 'Flag removed' : 'Conversation flagged for review'); detail.reload(); list.reload(); sum.reload(); } catch (e) { toast(errMsg(e), 'err'); }
  };
  return (
    <>
      <div className="page-head"><div><h1>Scart AI</h1><p>Monitor the in-app shopping assistant and tune what it suggests.</p></div>
        <Segmented value={tab} onChange={setTab} options={[['chats', 'Conversations'], ['config', 'Assistant settings']]} /></div>
      {s && <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Conversations" value={s.total} icon={<MessageSquare size={18} />} /><Stat label="Helpful rating" value={`${s.helpfulRate}%`} icon={<ThumbsUp size={18} />} tone="lime" />
        <Stat label="Avg response" value={`${(s.avgResponseMs / 1000).toFixed(1)}s`} icon={<Timer size={18} />} tone="aqua" /><Stat label="Flagged" value={s.flagged} icon={<Flag size={18} />} /></div>}
      {tab === 'chats' ? (
        <>
          <div className="grid g-main" style={{ marginBottom: 16 }}>
            <Card title="What shoppers ask about"><div className="chart-box" style={{ height: 190 }}><ResponsiveContainer><BarChart data={s?.topics.map((t) => ({ ...t, name: label(t.name) })) || []}>
              <XAxis dataKey="name" stroke="#6b8a7d" fontSize={12} tickLine={false} axisLine={false} /><YAxis hide /><Tooltip content={<ChartTip />} cursor={{ fill: 'rgba(255,255,255,.04)' }} /><Bar dataKey="value" name="Chats" fill="#5FD4C4" radius={[8, 8, 0, 0]} /></BarChart></ResponsiveContainer></div></Card>
            <Card title="Quick prompts shown in the app"><AIPrompts compact /></Card></div>
          <div className="toolbar"><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search conversations…" />
            <Select aria-label="Topic" style={{ width: 160 }} value={topic} onChange={(e) => { setTopic(e.target.value); setPage(1); }}><option value="">All topics</option>{['product', 'discount', 'alternatives', 'bill'].map((t) => <option key={t} value={t}>{label(t)}</option>)}</Select>
            <label className="check"><input type="checkbox" checked={!!flagged} onChange={(e) => { setFlagged(e.target.checked ? '1' : ''); setPage(1); }} /> Flagged only</label></div>
          <DataTable loading={list.loading} error={list.error} onRetry={list.reload} rows={list.data?.items} onRow={(r) => setSel(r.id)} pager={list.data && { page: list.data.page, limit: list.data.limit, total: list.data.total, onPage: setPage }}
            columns={[{ key: 'customerName', label: 'Customer' }, { key: 'preview', label: 'First message', render: (r) => <span className="muted">{r.preview.slice(0, 60)}</span> }, { key: 'topic', label: 'Topic', render: (r) => <Badge tone="info">{label(r.topic)}</Badge> },
              { key: 'messageCount', label: 'Messages' }, { key: 'flagged', label: '', render: (r) => (r.flagged ? <Badge tone="warn">Flagged</Badge> : null) }, { key: 'createdAt', label: 'When', render: (r) => ago(r.createdAt) }]} />
        </>
      ) : <Card><AIPrompts /></Card>}
      {sel && <Modal side title="Conversation" onClose={() => setSel(null)}>
        {detail.loading && !d ? <Skeleton /> : detail.error ? <ErrorBox message={detail.error} /> : d && (<>
          <div className="row wrap"><b>{d.customerName}</b><Badge tone="info">{label(d.topic)}</Badge>{d.flagged && <Badge tone="warn">Flagged</Badge>}</div>
          <div className="stack">{d.messages.map((m, i) => <div key={i} className={`bubble ${m.role}`}>{m.text}</div>)}</div>
          {can('ai:write') && <Btn icon={<Flag size={16} />} onClick={flag}>{d.flagged ? 'Remove flag' : 'Flag for review'}</Btn>}
        </>)}</Modal>}
    </>
  );
}

function AIPrompts({ compact }) {
  const { can } = useAuth(); const toast = useToast(); const { data, loading, reload } = useApi('/ai/config');
  const [f, setF] = useState(null); const [draft, setDraft] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setF({ enabled: data.enabled, tone: data.tone, quickPrompts: data.quickPrompts, blockedTopics: data.blockedTopics }); }, [data]);
  if (loading || !f) return <Skeleton rows={3} />;
  const ro = !can('ai:write');
  const save = async () => { setBusy(true); setErr(''); try { await api.put('/ai/config', f); toast('Assistant settings saved'); reload(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const add = () => { const v = draft.trim(); if (v.length >= 3 && f.quickPrompts.length < 8) { setF({ ...f, quickPrompts: [...f.quickPrompts, v] }); setDraft(''); } };
  return (
    <div className="stack">
      {err && <ErrorBox message={err} />}
      <div className="stack" style={{ gap: 8 }}>{f.quickPrompts.map((p, i) => <div className="list-row" key={i}><span>{p}</span>{!ro && <Btn size="sm" variant="ghost" aria-label={`Remove ${p}`} onClick={() => setF({ ...f, quickPrompts: f.quickPrompts.filter((_, j) => j !== i) })}><X size={14} /></Btn>}</div>)}</div>
      {!ro && <div className="row"><Input value={draft} maxLength={80} placeholder="Add a suggested question…" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} /><Btn icon={<Plus size={16} />} onClick={add}>Add</Btn></div>}
      {!compact && <div className="form-grid">
        <Field label="Assistant tone"><Select disabled={ro} value={f.tone} onChange={(e) => setF({ ...f, tone: e.target.value })}><option value="friendly">Friendly</option><option value="professional">Professional</option><option value="concise">Concise</option></Select></Field>
        <Field label="Blocked topics" hint="Comma separated"><Input disabled={ro} value={f.blockedTopics.join(', ')} onChange={(e) => setF({ ...f, blockedTopics: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></Field>
        <label className="check span2"><input type="checkbox" disabled={ro} checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Scart assistant is enabled in the app</label></div>}
      {!ro && <Btn variant="primary" disabled={busy} onClick={save}>Save changes</Btn>}
    </div>
  );
}
