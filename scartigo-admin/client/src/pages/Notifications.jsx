import CrudPage from '../components/CrudPage.jsx';
import { Badge } from '../components/ui.jsx';
import { ago, label } from '../lib/format.js';

export default function Notifications() {
  return (
    <CrudPage title="Notifications" subtitle="Send discounts, offers and updates to the Scartigo app." noun="Notification" endpoint="notifications" canEdit={false}
      perms={{ read: 'notifications:read', write: 'notifications:write' }}
      defaults={{ title: '', message: '', type: 'discount', audience: 'all' }}
      fields={[
        { name: 'title', label: 'Title', full: true, maxLength: 80, hint: 'e.g. 20% OFF on your favorite beverages' }, { name: 'message', label: 'Message', type: 'textarea', full: true, max: 240 },
        { name: 'type', label: 'Type', type: 'select', options: ['discount', 'offer', 'recommendation', 'order', 'system'].map((v) => ({ value: v, label: label(v) })) },
        { name: 'audience', label: 'Send to', type: 'select', options: [{ value: 'all', label: 'All shoppers' }, { value: 'active_30d', label: 'Active in last 30 days' }, { value: 'new_users', label: 'New shoppers' }] }]}
      columns={[
        { key: 'title', label: 'Notification', render: (r) => <div><b>{r.title}</b><span className="dim">{r.message}</span></div> },
        { key: 'type', label: 'Type', render: (r) => <Badge tone="info">{label(r.type)}</Badge> }, { key: 'audience', label: 'Audience', render: (r) => label(r.audience) },
        { key: 'sentAt', label: 'Sent', render: (r) => ago(r.sentAt) }]} />
  );
}
