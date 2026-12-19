// [path, label, lucide icon, required permission]
export const NAV = [
  { group: 'Overview', items: [['/', 'Dashboard', 'LayoutDashboard', 'dashboard:view']] },
  { group: 'Catalog', items: [['/products', 'Products', 'Package', 'products:read'], ['/categories', 'Categories', 'Tags', 'categories:read'], ['/inventory', 'Inventory', 'Warehouse', 'inventory:read']] },
  { group: 'Sales', items: [['/orders', 'Orders', 'ReceiptText', 'orders:read'], ['/payments', 'Payments', 'CreditCard', 'payments:read'], ['/customers', 'Customers', 'Users', 'customers:read'], ['/offers', 'Offers', 'Percent', 'offers:read']] },
  { group: 'Insights', items: [['/scans', 'Scan analytics', 'ScanLine', 'scans:read'], ['/ai', 'Scart AI', 'Sparkles', 'ai:read'], ['/reports', 'Reports', 'FileBarChart', 'reports:read'], ['/notifications', 'Notifications', 'Bell', 'notifications:read']] },
  { group: 'Administration', items: [['/staff', 'Staff & roles', 'ShieldCheck', 'staff:read'], ['/audit', 'Audit log', 'ScrollText', 'audit:read'], ['/settings', 'Settings', 'Settings', null]] },
];
