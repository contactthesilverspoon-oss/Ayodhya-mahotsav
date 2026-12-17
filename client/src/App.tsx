import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout } from './components/admin/AdminLayout';
import { RequireStaffAuth, StaffAuthProvider } from './context/StaffAuthContext';

const AdminLoginPage = lazy(() =>
  import('./pages/admin/AdminLoginPage').then((mod) => ({ default: mod.AdminLoginPage }))
);
const AdminOverviewPage = lazy(() =>
  import('./pages/admin/AdminOverviewPage').then((mod) => ({
    default: mod.AdminOverviewPage,
  }))
);
const AdminMediatorsPage = lazy(() =>
  import('./pages/admin/AdminMediatorsPage').then((mod) => ({
    default: mod.AdminMediatorsPage,
  }))
);
const StaffAccessCodesPage = lazy(() =>
  import('./pages/admin/StaffAccessCodesPage').then((mod) => ({
    default: mod.StaffAccessCodesPage,
  }))
);
const StaffInfluencersPage = lazy(() =>
  import('./pages/admin/StaffInfluencersPage').then((mod) => ({
    default: mod.StaffInfluencersPage,
  }))
);
const AdminEventPage = lazy(() =>
  import('./pages/admin/AdminEventPage').then((mod) => ({ default: mod.AdminEventPage }))
);
const AdminAuditLogsPage = lazy(() =>
  import('./pages/admin/AdminAuditLogsPage').then((mod) => ({
    default: mod.AdminAuditLogsPage,
  }))
);
const AdminDeviceRiskPage = lazy(() =>
  import('./pages/admin/AdminDeviceRiskPage').then((mod) => ({
    default: mod.AdminDeviceRiskPage,
  }))
);

function RouteLoadingFallback() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-16 text-sm text-[#75685D]">
      Loading admin workspace...
    </div>
  );
}

export function App() {
  return (
    <StaffAuthProvider>
      <BrowserRouter>
        <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            {/* Private Admin & Mediator Application Only (No Public Website) */}
            <Route path="/" element={<Navigate to="/admin/login" replace />} />
            <Route path="/admin/login" element={<AdminLoginPage />} />

            {/* Admin-Only Console */}
            <Route
              path="/admin"
              element={
                <RequireStaffAuth allowedRoles={['admin']}>
                  <AdminLayout />
                </RequireStaffAuth>
              }
            >
              <Route index element={<Navigate to="/admin/overview" replace />} />
              <Route path="overview" element={<AdminOverviewPage />} />
              <Route path="mediators" element={<AdminMediatorsPage />} />
              <Route path="codes" element={<StaffAccessCodesPage />} />
              <Route path="influencers" element={<StaffInfluencersPage />} />
              <Route path="event" element={<AdminEventPage />} />
              <Route path="audit-logs" element={<AdminAuditLogsPage />} />
              <Route path="device-risk" element={<AdminDeviceRiskPage />} />
            </Route>

            {/* Mediator Workspace (Strictly Scoped to Access Codes & Read-Only Registrations) */}
            <Route
              path="/mediator"
              element={
                <RequireStaffAuth allowedRoles={['admin', 'mediator']}>
                  <AdminLayout />
                </RequireStaffAuth>
              }
            >
              <Route index element={<Navigate to="/mediator/codes" replace />} />
              <Route path="codes" element={<StaffAccessCodesPage />} />
              <Route path="influencers" element={<StaffInfluencersPage />} />
            </Route>

            {/* Any unknown route redirects to the private login entry */}
            <Route path="*" element={<Navigate to="/admin/login" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </StaffAuthProvider>
  );
}

export default App;
