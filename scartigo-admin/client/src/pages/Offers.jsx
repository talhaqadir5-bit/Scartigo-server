import CrudPage from '../components/CrudPage.jsx';
import { Badge } from '../components/ui.jsx';
import { dateOnly } from '../lib/format.js';

const day = (d) => new Date(d).toISOString().slice(0, 10);
export default function Offers() {
  const today = new Date();
  return (
    <CrudPage title="Offers" subtitle="Campaigns that power “Special Offers” and discount notifications." noun="Offer" endpoint="offers"
      perms={{ read: 'offers:read', write: 'offers:write' }}
      defaults={{ name: '', description: '', type: 'percentage', value: 10, category: '', startsAt: day(today), endsAt: day(+today + 7 * 86400000), active: true }}
      toForm={(r) => ({ ...r, startsAt: day(r.startsAt), endsAt: day(r.endsAt) })}
      toPayload={(f) => ({ name: f.name, description: f.description, type: f.type, value: Number(f.value), category: f.category, startsAt: new Date(f.startsAt).toISOString(), endsAt: new Date(f.endsAt + 'T23:59:59').toISOString(), active: !!f.active })}
      fields={[
        { name: 'name', label: 'Offer name', full: true }, { name: 'type', label: 'Type', type: 'select', options: [{ value: 'percentage', label: 'Percentage off' }, { value: 'flat', label: 'Flat amount off (Rs.)' }] },
        { name: 'value', label: 'Value', type: 'number', min: 0 }, { name: 'category', label: 'Category (blank = all)' }, { name: 'description', label: 'Short description' },
        { name: 'startsAt', label: 'Starts', type: 'date' }, { name: 'endsAt', label: 'Ends', type: 'date' }, { name: 'active', label: 'Status', type: 'checkbox', checkLabel: 'Active', full: true }]}
      columns={[
        { key: 'name', label: 'Offer', render: (r) => <div><b>{r.name}</b><span className="dim">{r.description}</span></div> },
        { key: 'value', label: 'Discount', render: (r) => <Badge tone="brand">{r.type === 'percentage' ? `${r.value}% off` : `Rs. ${r.value} off`}</Badge> },
        { key: 'category', label: 'Applies to', render: (r) => r.category || 'All products' },
        { key: 'dates', label: 'Runs', render: (r) => `${dateOnly(r.startsAt)} – ${dateOnly(r.endsAt)}` },
        { key: 'active', label: 'Status', render: (r) => { const live = r.active && new Date(r.endsAt) > new Date(); return <Badge tone={live ? 'ok' : ''}>{live ? 'Live' : r.active ? 'Ended' : 'Paused'}</Badge>; } }]} />
  );
}
