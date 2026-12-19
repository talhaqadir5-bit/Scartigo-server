import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Inbox, Search, X, XCircle } from 'lucide-react';

export const cx = (...a) => a.filter(Boolean).join(' ');

export const Btn = ({ variant = '', size = '', icon, children, ...p }) =>
  <button type="button" {...p} className={cx('btn', variant, size, p.className)}>{icon}{children}</button>;

export const Card = ({ title, action, children, className, ...p }) => (
  <section className={cx('card', className)} {...p}>
    {(title || action) && <div className="card-head"><h3>{title}</h3>{action}</div>}
    {children}
  </section>
);

export function Badge({ tone = '', children }) { return <span className={cx('badge', tone)}>{children}</span>; }
const TONES = {
  paid: 'ok', completed: 'ok', active: 'ok', sent: 'ok', found: 'ok', ok: 'ok', true: 'ok',
  pending: 'warn', low: 'warn', refunded: 'warn', suspended: 'warn', flagged: 'warn',
  failed: 'bad', cancelled: 'bad', blocked: 'bad', out: 'bad', not_found: 'bad', locked: 'bad',
};
export const StatusBadge = ({ value }) => <Badge tone={TONES[value] || ''}>{String(value).replace(/_/g, ' ')}</Badge>;

export function Field({ label, error, hint, children, className }) {
  return <label className={cx('field', className)}><span>{label}</span>{children}{hint && !error && <small className="hint">{hint}</small>}{error && <small className="err" role="alert">{error}</small>}</label>;
}
export const Input = ({ invalid, ...p }) => <input className="input" aria-invalid={!!invalid} {...p} />;
export const Select = ({ invalid, children, ...p }) => <select className="select" aria-invalid={!!invalid} {...p}>{children}</select>;

export function SearchBox({ value, onChange, placeholder = 'Search…' }) {
  return <div className="search"><Search size={16} /><input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} maxLength={100} /></div>;
}

export function Segmented({ value, onChange, options }) {
  return <div className="seg" role="tablist">{options.map(([v, l]) => <button key={v} role="tab" aria-selected={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}</div>;
}

export function Modal({ title, onClose, children, footer, wide, side }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = prev; };
  }, [onClose]);
  const Box = side ? 'aside' : 'div';
  return (
    <div className={cx('overlay', side && 'side')} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Box className={side ? 'drawer' : cx('modal', wide && 'wide')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="m-head"><h2>{title}</h2><Btn variant="ghost icon" onClick={onClose} aria-label="Close"><X size={18} /></Btn></div>
        <div className="m-body">{children}</div>
        {footer && <div className="m-foot">{footer}</div>}
      </Box>
    </div>
  );
}

export const Empty = ({ title = 'Nothing here yet', text, action }) =>
  <div className="empty"><Inbox size={30} /><b>{title}</b>{text && <p>{text}</p>}{action}</div>;
export const ErrorBox = ({ message, onRetry }) =>
  <div className="alert err" role="alert"><AlertTriangle size={18} /><div className="grow">{message}</div>{onRetry && <Btn size="sm" onClick={onRetry}>Try again</Btn>}</div>;
export const Skeleton = ({ rows = 5 }) => <div className="stack">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" style={{ height: 20, width: `${70 + ((i * 13) % 30)}%` }} />)}</div>;

export function Pager({ page, limit, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="pager">
      <span>{total ? `${(page - 1) * limit + 1}–${Math.min(total, page * limit)} of ${total}` : '0 results'}</span>
      <div className="row"><Btn size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft size={16} /></Btn>
        <span>Page {page} of {pages}</span>
        <Btn size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight size={16} /></Btn></div>
    </div>
  );
}

export function DataTable({ columns, rows, loading, error, onRetry, onRow, empty, pager }) {
  if (error) return <ErrorBox message={error} onRetry={onRetry} />;
  return (
    <>
      <div className="tbl-wrap">
        <table>
          <thead><tr>{columns.map((c) => <th key={c.key} className={c.right ? 'right' : ''}>{c.label}</th>)}</tr></thead>
          <tbody>
            {loading && !rows?.length ? Array.from({ length: 6 }, (_, i) => <tr key={i}>{columns.map((c) => <td key={c.key}><div className="skeleton" /></td>)}</tr>)
              : rows?.map((r) => (
                <tr key={r.id || r.key} className={onRow ? 'click' : ''} onClick={() => onRow?.(r)} tabIndex={onRow ? 0 : undefined} onKeyDown={(e) => e.key === 'Enter' && onRow?.(r)}>
                  {columns.map((c) => <td key={c.key} className={cx(c.right && 'right', c.nowrap && 'nowrap')} onClick={c.stop ? (e) => e.stopPropagation() : undefined}>{c.render ? c.render(r) : r[c.key]}</td>)}
                </tr>))}
          </tbody>
        </table>
        {!loading && !rows?.length && (empty || <Empty title="No results" text="Try changing your search or filters." />)}
      </div>
      {pager && <Pager {...pager} />}
    </>
  );
}

export const Delta = ({ value }) => value == null ? null :
  <span className={cx('delta', value >= 0 ? 'up' : 'down')}>{value >= 0 ? '▲' : '▼'} {Math.abs(value)}%</span>;

export function Stat({ label, value, delta, icon, tone = '', foot }) {
  return <Card className="kpi"><span className={cx('ico', tone)}>{icon}</span><span className="l">{label}</span><span className="v">{value}</span>{delta !== undefined && <span><Delta value={delta} /> {delta != null && <span className="dim"> vs previous period</span>}</span>}{foot}</Card>;
}

export const ChartTip = ({ active, payload, label, fmt = (v) => v }) => active && payload?.length ? (
  <div className="tip"><b>{label ?? payload[0].name}</b>{payload.map((p) => <div key={p.dataKey || p.name} style={{ color: p.color || p.payload?.fill }}>{p.name}: {fmt(p.value)}</div>)}</div>) : null;

// ---- toasts ----
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, set] = useState([]);
  const push = useCallback((msg, kind = 'ok') => {
    const id = Math.random();
    set((s) => [...s, { id, msg, kind }]);
    setTimeout(() => set((s) => s.filter((t) => t.id !== id)), 4200);
  }, []);
  return <ToastCtx.Provider value={push}>{children}<div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={cx('toast', t.kind)}>{t.kind === 'ok' ? <CheckCircle2 size={18} /> : <XCircle size={18} />}<span>{t.msg}</span></div>)}</div></ToastCtx.Provider>;
}

export function Confirm({ title, text, confirmText = 'Confirm', danger, onConfirm, onClose, busy }) {
  return <Modal title={title} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant={danger ? 'danger' : 'primary'} disabled={busy} onClick={onConfirm}>{confirmText}</Btn></>}><p className="muted">{text}</p></Modal>;
}
