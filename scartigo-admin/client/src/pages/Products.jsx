import { useEffect, useState } from 'react';
import api from '../lib/api.js';
import CrudPage from '../components/CrudPage.jsx';
import { Badge, Select } from '../components/ui.jsx';
import { finalPrice, money } from '../lib/format.js';

const split = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

export default function Products() {
  const [cats, setCats] = useState([]);
  useEffect(() => { api.get('/categories', { params: { all: 1 } }).then((r) => setCats(r.data.items)).catch(() => {}); }, []);
  const color = (f) => cats.find((c) => c.name === f.category)?.color || '#FF9E20';

  return (
    <CrudPage title="Products" subtitle="Everything shoppers can scan in-store. Barcodes must be unique." noun="Product" endpoint="products"
      perms={{ read: 'products:read', write: 'products:write', del: 'products:delete' }}
      preview={color}
      defaults={{ name: '', brand: '', category: cats[0]?.name || 'Beverages', price: '', discountPercentage: 0, barcode: '', stock: 0, lowStockThreshold: 15, description: '', ingredients: '', image: '', available: true }}
      toForm={(r) => ({ ...r, ingredients: (r.ingredients || []).join(', ') })}
      toPayload={(f) => ({ name: f.name, brand: f.brand, category: f.category, description: f.description, ingredients: split(f.ingredients), price: Number(f.price), discountPercentage: Number(f.discountPercentage || 0), image: f.image || '', barcode: f.barcode, stock: Number(f.stock || 0), lowStockThreshold: Number(f.lowStockThreshold || 0), available: !!f.available })}
      fields={[
        { name: 'name', label: 'Product name' }, { name: 'brand', label: 'Brand' },
        { name: 'category', label: 'Category', type: 'select', options: cats.map((c) => c.name) },
        { name: 'barcode', label: 'Barcode / QR value', hint: 'What the in-app scanner reads' },
        { name: 'price', label: 'Price (Rs.)', type: 'number', min: 0, step: '0.01' }, { name: 'discountPercentage', label: 'Discount (%)', type: 'number', min: 0, max: 90 },
        { name: 'stock', label: 'Units in stock', type: 'number', min: 0 }, { name: 'lowStockThreshold', label: 'Low-stock alert at', type: 'number', min: 0 },
        { name: 'ingredients', label: 'Ingredients', hint: 'Separate with commas', full: true },
        { name: 'description', label: 'Description', type: 'textarea', full: true, max: 1000 },
        { name: 'image', label: 'Image link (https://)', full: true },
        { name: 'available', label: 'Availability', type: 'checkbox', checkLabel: 'Available to shoppers', full: true },
      ]}
      columns={[
        { key: 'name', label: 'Product', render: (r) => { const c = cats.find((x) => x.name === r.category); return <div className="cell-main"><span className="swatch" style={{ background: c?.color || '#FF9E20' }}>{r.name[0]}</span><div><b>{r.name}</b><span className="dim">{r.brand} · {r.barcode}</span></div></div>; } },
        { key: 'category', label: 'Category' },
        { key: 'price', label: 'Price', render: (r) => r.discountPercentage ? <><b>{money(finalPrice(r))}</b> <s className="dim">{money(r.price)}</s> <Badge tone="brand">{r.discountPercentage}% off</Badge></> : money(r.price) },
        { key: 'stock', label: 'Stock', render: (r) => <Badge tone={r.stock === 0 ? 'bad' : r.stock <= r.lowStockThreshold ? 'warn' : 'ok'}>{r.stock} units</Badge> },
        { key: 'available', label: 'Status', render: (r) => <Badge tone={r.available ? 'ok' : ''}>{r.available ? 'Available' : 'Hidden'}</Badge> },
      ]}
      filters={(f, set) => <Select aria-label="Stock filter" style={{ width: 170 }} value={f.stock || ''} onChange={(e) => set({ ...f, stock: e.target.value })}><option value="">All stock levels</option><option value="low">Low stock</option><option value="out">Out of stock</option></Select>}
    />
  );
}
