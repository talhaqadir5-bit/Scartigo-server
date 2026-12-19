import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from './context/AuthContext.jsx';
import Layout from './components/Layout.jsx';
import Login from './pages/Login.jsx';
import { Empty, Skeleton } from './components/ui.jsx';

const page = (f) => lazy(f);
const P = {
  Dashboard: page(() => import('./pages/Dashboard.jsx')), Products: page(() => import('./pages/Products.jsx')),
  Categories: page(() => import('./pages/Categories.jsx')), Inventory: page(() => import('./pages/Inventory.jsx')),
  Orders: page(() => import('./pages/Orders.jsx')), Payments: page(() => import('./pages/Payments.jsx')),
  Customers: page(() => import('./pages/Customers.jsx')), Offers: page(() => import('./pages/Offers.jsx')),
  Scans: page(() => import('./pages/Scans.jsx')), AI: page(() => import('./pages/AIAssistant.jsx')),
  Reports: page(() => import('./pages/Reports.jsx')), Notifications: page(() => import('./pages/Notifications.jsx')),
  Staff: page(() => import('./pages/Staff.jsx')), Audit: page(() => import('./pages/AuditLog.jsx')), Settings: page(() => import('./pages/Settings.jsx')),
};


function Forbidden() {
  return <Empty title="You don’t have access to this area" text="Ask a Super Admin to change your role if you need it." action={<ShieldAlert size={20} />} />;
}

function Guard({ perm, children }) {
  const { user, loading, can, mfaSetupRequired } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="content"><Skeleton rows={8} /></div>;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if ((user.mustChangePassword || mfaSetupRequired) && loc.pathname !== '/settings') return <Navigate to="/settings" replace />;
  if (perm && !can(perm)) return <Forbidden />;
  return children;
}

export default function App() {
  const { user, loading } = useAuth();
  const wrap = (el, perm) => <Guard perm={perm}>{el}</Guard>;
  return (
    <Suspense fallback={<div className="content"><Skeleton rows={8} /></div>}>
      <Routes>
        <Route path="/login" element={!loading && user ? <Navigate to="/" replace /> : <Login />} />
        <Route element={<Layout />}>
          <Route index element={wrap(<P.Dashboard />, 'dashboard:view')} />
          <Route path="products" element={wrap(<P.Products />, 'products:read')} />
          <Route path="categories" element={wrap(<P.Categories />, 'categories:read')} />
          <Route path="inventory" element={wrap(<P.Inventory />, 'inventory:read')} />
          <Route path="orders" element={wrap(<P.Orders />, 'orders:read')} />
          <Route path="payments" element={wrap(<P.Payments />, 'payments:read')} />
          <Route path="customers" element={wrap(<P.Customers />, 'customers:read')} />
          <Route path="offers" element={wrap(<P.Offers />, 'offers:read')} />
          <Route path="scans" element={wrap(<P.Scans />, 'scans:read')} />
          <Route path="ai" element={wrap(<P.AI />, 'ai:read')} />
          <Route path="reports" element={wrap(<P.Reports />, 'reports:read')} />
          <Route path="notifications" element={wrap(<P.Notifications />, 'notifications:read')} />
          <Route path="staff" element={wrap(<P.Staff />, 'staff:read')} />
          <Route path="audit" element={wrap(<P.Audit />, 'audit:read')} />
          <Route path="settings" element={wrap(<P.Settings />)} />
          <Route path="*" element={<Empty title="Page not found" text="That page doesn’t exist." />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
