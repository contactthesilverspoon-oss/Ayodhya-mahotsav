import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout } from './components/admin/AdminLayout';
import { RequireStaffAuth, StaffAuthProvider } from './context/StaffAuthContext';

const RegisterPage = lazy(() =>
  import('./pages/public/RegisterPage').then((mod) => ({ default: mod.RegisterPage }))
);
const VotePage = lazy(() =>
  import('./pages/public/VotePage').then((mod) => ({ default: mod.VotePage }))
);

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
const AdminAwardsPage = lazy(() =>
  import('./pages/admin/AdminAwardsPage').then((mod) => ({
    default: mod.AdminAwardsPage,
  }))
);
const AdminVotersPage = lazy(() =>
  import('./pages/admin/AdminVotersPage').then((mod) => ({
    default: mod.AdminVotersPage,
  }))
);
const AdminExportsPage = lazy(() =>
  import('./pages/admin/AdminExportsPage').then((mod) => ({
    default: mod.AdminExportsPage,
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
      Loading...
    </div>
  );
}

export function App() {
  return (
    <StaffAuthProvider>
      <BrowserRouter>
        <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            {/* No marketing homepage: root redirects cleanly to Admin Portal */}
            <Route path="/" element={<Navigate to="/admin/login" replace />} />

            {/* Module 2: Participant Registration Portal */}
            <Route path="/register" element={<RegisterPage />} />

            {/* Module 3: Participant-Specific Voter Voting Page */}
            <Route path="/vote/:slug" element={<VotePage />} />

            {/* Module 1: Staff Authentication & Private Admin/Mediator Dashboards */}
            <Route path="/admin/login" element={<AdminLoginPage />} />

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
              <Route path="awards" element={<AdminAwardsPage />} />
              <Route path="voters" element={<AdminVotersPage />} />
              <Route path="exports" element={<AdminExportsPage />} />
              <Route path="event" element={<AdminEventPage />} />
              <Route path="audit-logs" element={<AdminAuditLogsPage />} />
              <Route path="device-risk" element={<AdminDeviceRiskPage />} />
            </Route>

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

            {/* Fallback */}
            <Route path="*" element={<Navigate to="/admin/login" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </StaffAuthProvider>
  );
}

export default App;
