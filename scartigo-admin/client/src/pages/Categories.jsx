import CrudPage from '../components/CrudPage.jsx';
import { Badge } from '../components/ui.jsx';

export default function Categories() {
  return (
    <CrudPage title="Categories" subtitle="The chips shoppers use to browse the app." noun="Category" endpoint="categories"
      perms={{ read: 'categories:read', write: 'categories:write' }} defaults={{ name: '', color: '#FF9E20', description: '', active: true }}
      fields={[{ name: 'name', label: 'Name' }, { name: 'color', label: 'Colour (hex)', hint: 'e.g. #FF9E20' }, { name: 'description', label: 'Description', full: true }, { name: 'active', label: 'Visibility', type: 'checkbox', checkLabel: 'Show in the app', full: true }]}
      columns={[
        { key: 'name', label: 'Category', render: (r) => <div className="cell-main"><span className="swatch" style={{ background: r.color }}>{r.name[0]}</span><b>{r.name}</b></div> },
        { key: 'description', label: 'Description' }, { key: 'color', label: 'Colour', render: (r) => <span className="dim">{r.color}</span> },
        { key: 'active', label: 'Status', render: (r) => <Badge tone={r.active ? 'ok' : ''}>{r.active ? 'Visible' : 'Hidden'}</Badge> }]} />
  );
}
