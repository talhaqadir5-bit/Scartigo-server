import { useEffect, useState } from 'react';
import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { LayoutDashboard, Package, Tags, Warehouse, ReceiptText, CreditCard, Users, Percent, ScanLine, Sparkles, FileBarChart, Bell, ShieldCheck, ScrollText, Settings, LogOut, Menu } from 'lucide-react';

const ICONS = { LayoutDashboard, Package, Tags, Warehouse, ReceiptText, CreditCard, Users, Percent, ScanLine, Sparkles, FileBarChart, Bell, ShieldCheck, ScrollText, Settings };
import { NAV } from '../lib/nav.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Btn } from './ui.jsx';

export const Logo = ({ size = 36 }) => (
  <span className="logo" style={{ width: size, height: size }}>
    <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4h2.5l2.2 10.2a1.5 1.5 0 0 0 1.5 1.2h8.2a1.5 1.5 0 0 0 1.5-1.1L20.5 8H6.2" /><circle cx="9.5" cy="19.5" r="1.2" /><circle cx="17" cy="19.5" r="1.2" /></svg>
  </span>
);

const ROLE = { super_admin: 'Super Admin', admin: 'Admin', store_manager: 'Store Manager', inventory_clerk: 'Inventory Clerk', support_agent: 'Support Agent', analyst: 'Analyst' };
const initials = (n = '') => n.split(' ').map((x) => x[0]).slice(0, 2).join('').toUpperCase();

export default function Layout() {
  const { user, loading, can, logout, timeout } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  if (!loading && !user) return <Navigate to="/login" replace />;
  if (!user) return null;
  const current = NAV.flatMap((g) => g.items).find(([to]) => to === loc.pathname)?.[1] || 'Scartigo';

  return (
    <div className="shell">
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand"><Logo /><div><b>SCARTIGO</b><small>Admin console</small></div></div>
        <nav className="nav">
          {NAV.map((g) => {
            const items = g.items.filter(([, , , perm]) => !perm || can(perm));
            return items.length ? (
              <div key={g.group}>
                <div className="nav-group">{g.group}</div>
                {items.map(([to, name, icon]) => { const I = ICONS[icon]; return <NavLink key={to} to={to} end={to === '/'}><I size={18} />{name}</NavLink>; })}
              </div>) : null;
          })}
        </nav>
        <div className="side-foot">
          <div className="row"><ShieldCheck size={16} color="#D8F581" /><b>Secure session</b></div>
          <p className="muted" style={{ marginTop: 4 }}>Auto sign-out after {timeout} min of inactivity.{user.mfaEnabled ? ' Two-factor is on.' : ''}</p>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <Btn className="menu-btn" variant="ghost icon" aria-label="Open menu" onClick={() => setOpen(true)}><Menu size={20} /></Btn>
          <span className="crumb">{current}</span>
          <span className="grow" />
          <div className="row" style={{ textAlign: 'right' }}>
            <div style={{ lineHeight: 1.2 }}><b style={{ display: 'block', fontSize: 14 }}>{user.name}</b><small className="muted">{ROLE[user.role] || user.role}</small></div>
            <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
            <Btn variant="ghost icon" aria-label="Sign out" title="Sign out" onClick={() => logout()}><LogOut size={18} /></Btn>
          </div>
        </header>
        <main className="content" id="main"><Outlet /></main>
      </div>
      {open && <div className="overlay" style={{ zIndex: 65 }} onClick={() => setOpen(false)} />}
    </div>
  );
}
