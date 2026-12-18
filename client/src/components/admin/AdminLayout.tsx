import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { clientEnv } from '../../config/env';
import { useStaffAuth } from '../../context/StaffAuthContext';

interface NavItem {
  to: string;
  label: string;
  adminOnly?: boolean;
}

const ADMIN_NAV_ITEMS: NavItem[] = [
  { to: '/admin/overview', label: 'Overview', adminOnly: true },
  { to: '/admin/mediators', label: 'Mediators', adminOnly: true },
  { to: '/admin/codes', label: 'Access Codes' },
  { to: '/admin/influencers', label: 'Participants' },
  { to: '/admin/awards', label: 'Awards & Winners', adminOnly: true },
  { to: '/admin/voters', label: 'Voters & Votes', adminOnly: true },
  { to: '/admin/exports', label: 'Exports & Data', adminOnly: true },
  { to: '/admin/event', label: 'Event Settings', adminOnly: true },
  { to: '/admin/audit-logs', label: 'Audit Logs', adminOnly: true },
  { to: '/admin/device-risk', label: 'Device Risk', adminOnly: true },
];

const MEDIATOR_NAV_ITEMS: NavItem[] = [
  { to: '/mediator/codes', label: 'Access Codes' },
  { to: '/mediator/influencers', label: 'Participants' },
];

export function AdminLayout() {
  const { user, logout } = useStaffAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const navItems =
    user?.role === 'admin' ? ADMIN_NAV_ITEMS : MEDIATOR_NAV_ITEMS;

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      navigate('/admin/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF6EE] text-[#1F1A17] lg:flex">
      {/* Mobile Header */}
      <div className="sticky top-0 z-30 flex items-center justify-between border-b border-[#E5D8C0] bg-[#FAF6EE] px-4 py-3 lg:hidden">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-md border border-[#C58B2A]/60 bg-[#1F1A17] font-serif text-sm font-bold text-[#FAF6EE]"
          >
            अ
          </span>
          <div>
            <p className="font-display text-lg font-bold leading-none text-[#1F1A17]">
              {clientEnv.eventName}
            </p>
            <p className="text-[10px] uppercase tracking-[0.16em] text-[#75685D]">
              {user?.role === 'admin' ? 'Admin Console' : 'Mediator Workspace'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen((prev) => !prev)}
          aria-expanded={sidebarOpen}
          className="rounded-md border border-[#E5D8C0] bg-[#F3ECDE] px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#1F1A17]"
        >
          {sidebarOpen ? 'Close' : 'Menu'}
        </button>
      </div>

      {/* Mobile Backdrop */}
      {sidebarOpen ? (
        <div
          className="fixed inset-0 z-30 bg-[#1F1A17]/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-[#E5D8C0] bg-[#F3ECDE] transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="border-b border-[#E5D8C0] px-5 py-5">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#C58B2A]/60 bg-[#1F1A17] font-serif text-base font-bold text-[#FAF6EE]"
            >
              अ
            </span>
            <div>
              <p className="font-display text-xl font-bold leading-tight text-[#1F1A17]">
                {clientEnv.eventName}
              </p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
                {user?.role === 'admin' ? 'Admin Console' : 'Mediator Portal'}
              </p>
            </div>
          </div>
        </div>

        <nav aria-label="Dashboard navigation" className="flex-1 space-y-1 px-3 py-4">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setSidebarOpen(false)}
              className={({ isActive }) =>
                `block rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-[#1F1A17] text-[#FAF6EE]'
                    : 'text-[#4A4039] hover:bg-[#FAF6EE] hover:text-[#1F1A17]'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-[#E5D8C0] p-4">
          <div className="rounded-lg border border-[#E5D8C0] bg-[#FAF6EE] p-3">
            <p className="truncate text-xs font-semibold text-[#1F1A17]">
              {user?.name}
            </p>
            <p className="truncate text-[11px] text-[#75685D]">{user?.email}</p>
            <span className="mt-2 inline-block rounded bg-[#F3ECDE] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#8E3012]">
              Role: {user?.role}
            </span>
          </div>

          <div className="mt-3 flex flex-col gap-2">
            <button
              type="button"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
              className="rounded-md border border-[#B4431F]/40 bg-white px-3 py-2 text-xs font-semibold text-[#8E3012] hover:bg-red-50 disabled:opacity-50"
            >
              {loggingOut ? 'Signing Out...' : 'Sign Out'}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <div className="mx-auto max-w-6xl">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
