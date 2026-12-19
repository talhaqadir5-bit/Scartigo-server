export const money = (n) => `Rs. ${Math.round(n || 0).toLocaleString('en-PK')}`;
export const num = (n) => (n ?? 0).toLocaleString('en-PK');
export const compact = (n) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
export const dateTime = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const dateOnly = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const ago = (d) => {
  const s = Math.max(1, Math.floor((Date.now() - +new Date(d)) / 1000));
  if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`; return `${Math.floor(s / 86400)}d ago`;
};
export const finalPrice = (p) => Math.round(p.price * (1 - (p.discountPercentage || 0) / 100));
export const label = (s) => String(s || '').replace(/[._]/g, ' ').replace(/^./, (c) => c.toUpperCase());
