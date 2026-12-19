// Single source of truth for authorization. The client receives the resolved list from /auth/me
// only to hide UI; every route re-checks on the server.
const ALL = [
  'dashboard:view',
  'products:read', 'products:write', 'products:delete',
  'categories:read', 'categories:write',
  'inventory:read', 'inventory:write',
  'orders:read', 'orders:write', 'orders:refund',
  'payments:read',
  'customers:read', 'customers:write',
  'offers:read', 'offers:write',
  'scans:read',
  'ai:read', 'ai:write',
  'notifications:read', 'notifications:write',
  'reports:read',
  'staff:read', 'staff:write',
  'audit:read',
  'settings:read', 'settings:write',
];

export const ROLES = {
  super_admin: { label: 'Super Admin', permissions: ['*'] },
  admin: {
    label: 'Admin',
    permissions: ALL.filter((p) => !['staff:write', 'settings:write'].includes(p)),
  },
  store_manager: {
    label: 'Store Manager',
    permissions: [
      'dashboard:view', 'products:read', 'products:write', 'categories:read', 'categories:write',
      'inventory:read', 'inventory:write', 'orders:read', 'orders:write', 'orders:refund',
      'payments:read', 'customers:read', 'offers:read', 'offers:write', 'scans:read',
      'notifications:read', 'notifications:write', 'reports:read',
    ],
  },
  inventory_clerk: {
    label: 'Inventory Clerk',
    permissions: ['dashboard:view', 'products:read', 'categories:read', 'inventory:read', 'inventory:write', 'scans:read'],
  },
  support_agent: {
    label: 'Support Agent',
    permissions: ['dashboard:view', 'orders:read', 'customers:read', 'ai:read', 'notifications:read'],
  },
  analyst: {
    label: 'Analyst',
    permissions: ['dashboard:view', 'reports:read', 'scans:read', 'ai:read', 'payments:read', 'orders:read'],
  },
};
export const ROLE_KEYS = Object.keys(ROLES);

export function permissionsFor(role) {
  const r = ROLES[role];
  if (!r) return [];
  return r.permissions.includes('*') ? ['*', ...ALL] : r.permissions;
}
export const hasPermission = (role, perm) => {
  const p = ROLES[role]?.permissions;
  return !!p && (p.includes('*') || p.includes(perm));
};
